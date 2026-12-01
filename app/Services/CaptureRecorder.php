<?php

namespace App\Services;

use App\Enums\CameraSide;
use App\Enums\CaptureType;
use App\Http\Requests\StoreCaptureRequest;
use App\Http\Requests\StoreDirectCaptureRequest;
use App\Jobs\BackupCaptureToGoogleDrive;
use App\Jobs\GenerateCaptureDerivatives;
use App\Models\Album;
use App\Models\Capture;
use App\Models\Layout;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * Stores an uploaded collage or boomerang, its raw shots and signature,
 * attaches it to the guest album and queues the gallery derivatives.
 */
class CaptureRecorder
{
    public function __construct(
        private AlbumRegistry $albums,
        private ImageDerivatives $images,
    ) {}

    /**
     * @return array{capture: Capture, created: bool}
     */
    public function record(StoreCaptureRequest $request): array
    {
        $type = $request->captureType();
        $uuid = (string) Str::uuid();
        $folder = now()->format('Ymd');
        $disk = Storage::disk('public');

        /** @var UploadedFile $media */
        $media = $request->file('media');
        $mediaExtension = $this->extensionFor($media, $type);
        $mediaPath = $disk->putFileAs("captures/{$folder}", $media, "{$uuid}.{$mediaExtension}");

        $posterPath = null;
        if ($request->hasFile('poster')) {
            $posterPath = $disk->putFileAs("captures/{$folder}", $request->file('poster'), "{$uuid}-poster.jpg");
        }

        $signaturePath = null;
        if ($request->hasFile('signature')) {
            $signaturePath = $disk->putFileAs('signatures', $request->file('signature'), "{$uuid}.png");
        }

        $shotPaths = [];
        foreach (array_values($request->file('shots', [])) as $index => $shot) {
            $shotPaths[$index + 1] = $disk->putFileAs("shots/{$folder}/{$uuid}", $shot, ($index + 1).'.jpg');
        }

        $storedPaths = array_values(array_filter([$mediaPath, $posterPath, $signaturePath, ...$shotPaths]));
        $dimensions = $this->dimensionsFor($request, $type, $disk->path($posterPath ?? $mediaPath));

        $capture = $this->create($request, [
            'uuid' => $uuid,
            'media_path' => $mediaPath,
            'poster_path' => $posterPath,
            'signature_path' => $signaturePath,
            'mime' => (string) $media->getMimeType(),
            'size_bytes' => (int) $media->getSize(),
            ...$dimensions,
        ], $shotPaths);

        if ($capture === null) {
            // The same capture arrived twice at once; keep the first copy only.
            $disk->delete($storedPaths);

            return ['capture' => $this->firstCopy($request), 'created' => false];
        }

        GenerateCaptureDerivatives::dispatch($capture);

        if (config('services.google_drive.backup_enabled')) {
            BackupCaptureToGoogleDrive::queueFor($capture);
        }

        return ['capture' => $capture, 'created' => true];
    }

    /**
     * Saves a capture whose files the phone already sent to Google Drive.
     *
     * @param  list<array{field: string, mime: string, size: int, id: string}>  $files
     * @return array{capture: Capture, created: bool}
     */
    public function recordFromDrive(StoreDirectCaptureRequest $request, array $files): array
    {
        $uuid = (string) Str::uuid();
        $folder = now()->format('Ymd');
        $attributes = ['uuid' => $uuid, 'poster_path' => null, 'signature_path' => null];
        $driveFiles = [];

        foreach ($files as $file) {
            $path = match ($file['field']) {
                'media' => $attributes['media_path'] = "captures/{$folder}/{$uuid}.".$this->extensionForMime($file['mime']),
                'poster' => $attributes['poster_path'] = "captures/{$folder}/{$uuid}-poster.jpg",
                'signature' => $attributes['signature_path'] = "signatures/{$uuid}.png",
            };
            $driveFiles[$path] = $file['id'];

            if ($file['field'] === 'media') {
                $attributes['mime'] = $file['mime'];
                $attributes['size_bytes'] = $file['size'];
            }
        }

        $capture = $this->create($request, [
            ...$attributes,
            'width' => $request->filled('width') ? $request->integer('width') : null,
            'height' => $request->filled('height') ? $request->integer('height') : null,
            'dominant_color' => $request->input('dominant_color'),
            'drive_backup_status' => Capture::DRIVE_BACKUP_COMPLETE,
            'drive_files' => $driveFiles,
            'drive_backed_up_at' => now(),
            'stored_in_drive_at' => now(),
        ], []);

        return ['capture' => $capture ?? $this->firstCopy($request), 'created' => $capture !== null];
    }

    /**
     * Adds the raw shots the phone sent to Drive after the photo itself. Does
     * nothing when they were already added, so a retry is harmless.
     *
     * @param  list<array{field: string, mime: string, size: int, id: string}>  $files
     */
    public function addShotsFromDrive(Capture $capture, array $files): void
    {
        DB::transaction(function () use ($capture, $files): void {
            $locked = Capture::query()->lockForUpdate()->findOrFail($capture->id);

            if ($locked->shots()->exists()) {
                return;
            }

            $folder = $locked->created_at?->format('Ymd') ?? now()->format('Ymd');
            $driveFiles = $locked->drive_files ?? [];

            foreach ($files as $index => $file) {
                $position = $index + 1;
                $path = "shots/{$folder}/{$locked->uuid}/{$position}.jpg";
                $locked->shots()->create(['position' => $position, 'image_path' => $path]);
                $driveFiles[$path] = $file['id'];
            }

            $locked->update(['drive_files' => $driveFiles]);
        });
    }

    /**
     * Saves the capture, its shots and its place in the guest album. Returns
     * null when the same capture was saved by another request a moment ago.
     *
     * @param  array<string, mixed>  $attributes
     * @param  array<int, string>  $shotPaths
     */
    private function create(StoreCaptureRequest $request, array $attributes, array $shotPaths): ?Capture
    {
        $type = $request->captureType();
        $album = null;

        if ($request->filled('album_client_uuid')) {
            $album = $this->albums->findOrCreate(
                (string) $request->input('album_client_uuid'),
                $request->input('guest_name'),
                $request->input('station'),
            )['album'];
        }

        try {
            return DB::transaction(function () use ($request, $type, $attributes, $shotPaths, $album): Capture {
                $capture = Capture::query()->create([
                    'client_uuid' => $request->input('client_uuid'),
                    'type' => $type,
                    'layout_id' => $type === CaptureType::Collage
                        ? Layout::query()->where('slug', $request->input('layout'))->value('id')
                        : null,
                    'album_id' => $album?->id,
                    'look' => $request->input('look'),
                    'duration_ms' => $request->filled('duration_ms') ? $request->integer('duration_ms') : null,
                    'guest_name' => $this->clean($request->input('guest_name')),
                    'message' => $this->clean($request->input('message')),
                    'camera' => $request->input('camera', CameraSide::Front->value),
                    'station' => $request->input('station'),
                    'device' => Str::limit((string) $request->userAgent(), 157),
                    'ip' => $request->ip(),
                    'group_tag' => $request->input('group_tag'),
                    'table_no' => $request->filled('table_no') ? $request->integer('table_no') : null,
                    'challenge_id' => $request->filled('challenge_id') ? $request->integer('challenge_id') : null,
                    ...$attributes,
                ]);

                foreach ($shotPaths as $position => $path) {
                    $capture->shots()->create(['position' => $position, 'image_path' => $path]);
                }

                if ($album !== null) {
                    Album::query()->whereKey($album->id)->increment('captures_count');
                }

                return $capture;
            });
        } catch (UniqueConstraintViolationException) {
            return null;
        }
    }

    private function firstCopy(StoreCaptureRequest $request): Capture
    {
        return Capture::query()->where('client_uuid', $request->input('client_uuid'))->firstOrFail();
    }

    /**
     * Collages are measured from the file; boomerangs trust the size the booth
     * recorded the clip at, falling back to the poster image.
     *
     * @return array{width: int|null, height: int|null}
     */
    private function dimensionsFor(StoreCaptureRequest $request, CaptureType $type, string $imagePath): array
    {
        if ($type === CaptureType::Boomerang && $request->filled(['width', 'height'])) {
            return ['width' => $request->integer('width'), 'height' => $request->integer('height')];
        }

        return $this->images->dimensions($imagePath) ?? ['width' => null, 'height' => null];
    }

    private function extensionFor(UploadedFile $file, CaptureType $type): string
    {
        if ($type === CaptureType::Collage) {
            return 'jpg';
        }

        return $this->extensionForMime((string) $file->getMimeType());
    }

    private function extensionForMime(string $mime): string
    {
        return match ($mime) {
            'image/jpeg' => 'jpg',
            'video/mp4' => 'mp4',
            'image/gif' => 'gif',
            default => 'webm',
        };
    }

    private function clean(mixed $value): ?string
    {
        if (! is_string($value)) {
            return null;
        }

        $value = trim($value);

        return $value === '' ? null : $value;
    }
}
