<?php

namespace App\Services;

use App\Enums\CaptureType;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Http\Client\PendingRequest;
use Illuminate\Http\Client\Pool;
use Illuminate\Http\Client\RequestException;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\Http;
use Illuminate\Validation\ValidationException;
use JsonException;
use RuntimeException;
use Throwable;

/**
 * Lets a phone send a capture's files straight to Google Drive. open() hands
 * out one-time upload links and a sealed ticket describing what was promised;
 * finish() checks that exactly those files arrived and makes the ones guests
 * see viewable by link. No photo passes through this server.
 *
 * The photo guests see goes first; its raw shots follow on a second ticket.
 * Files go into one private folder per day, so nothing waits for a new folder.
 */
class DirectDriveUpload
{
    public const PURPOSE_CAPTURE = 'capture';

    public const PURPOSE_SHOTS = 'shots';

    private const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';

    private const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id';

    /** Guests see these; raw shots stay private to the couple's Drive. */
    private const SHARED_FIELDS = ['media', 'poster', 'signature'];

    private const FOLDER_NAMES = [
        self::PURPOSE_CAPTURE => 'Photos',
        self::PURPOSE_SHOTS => 'Raw shots',
    ];

    private const FOLDER_CACHE_HOURS = 6;

    public function __construct(private GoogleDriveBackup $drive) {}

    /**
     * Google only lets a browser use an upload link from the origin named when
     * the link was requested.
     *
     * @param  list<array{field: string, mime: string, size: int}>  $files
     * @return array{ticket: string, urls: list<string>}
     */
    public function open(string $clientUuid, CaptureType $type, array $files, string $origin, string $purpose = self::PURPOSE_CAPTURE): array
    {
        $token = $this->drive->accessToken();
        $folderName = $this->folderName($purpose);
        $folderId = $this->folder($token, $folderName);
        $names = $this->namesFor($clientUuid, $files);

        try {
            $responses = $this->pool($files, fn (PendingRequest $request, array $file, int $index) => $request
                ->withToken($token)
                ->withHeaders([
                    'Origin' => $origin,
                    'X-Upload-Content-Type' => $file['mime'],
                    'X-Upload-Content-Length' => (string) $file['size'],
                ])
                ->post(self::UPLOAD_API, [
                    'name' => $names[$index],
                    'mimeType' => $file['mime'],
                    'parents' => [$folderId],
                    'appProperties' => ['photobooth_client_uuid' => $clientUuid],
                ]));
        } catch (RequestException $exception) {
            // The folder was deleted in Drive: the next try makes a new one.
            if ($exception->response->notFound()) {
                Cache::forget($this->folderCacheKey($folderName));
            }

            throw $exception;
        }

        $urls = array_map(fn (Response $response): string => $response->header('Location'), $responses);

        if (in_array('', $urls, true)) {
            throw new RuntimeException('Google Drive did not return an upload link.');
        }

        return [
            'ticket' => Crypt::encryptString((string) json_encode([
                'client_uuid' => $clientUuid,
                'type' => $type->value,
                'purpose' => $purpose,
                'folder_id' => $folderId,
                'files' => $files,
            ])),
            'urls' => $urls,
        ];
    }

    /**
     * @param  list<string>  $fileIds  In the order the upload links were given out.
     * @return list<array{field: string, mime: string, size: int, id: string}>
     */
    public function finish(string $ticket, array $fileIds, string $clientUuid, CaptureType $type, string $purpose = self::PURPOSE_CAPTURE): array
    {
        $promised = $this->readTicket($ticket);

        if (! $this->matches($promised, $clientUuid, $type, $purpose) || count($promised['files']) !== count($fileIds)) {
            throw $this->rejected();
        }

        $token = $this->drive->accessToken();
        $found = $this->pool($fileIds, fn (PendingRequest $request, string $fileId) => $request
            ->withToken($token)
            ->get(self::DRIVE_API.'/'.rawurlencode($fileId), [
                'fields' => 'id,size,mimeType,parents,trashed,appProperties',
                'supportsAllDrives' => 'true',
            ]), missingIsRejected: true);

        $files = [];

        foreach ($promised['files'] as $index => $file) {
            $actual = $found[$index];

            $arrived = $actual->json('id') === $fileIds[$index]
                && (int) $actual->json('size') === $file['size']
                && $actual->json('mimeType') === $file['mime']
                && $actual->json('parents') === [$promised['folder_id']]
                && $actual->json('trashed') === false
                && $actual->json('appProperties.photobooth_client_uuid') === $clientUuid;

            if (! $arrived) {
                // Someone may have trashed the day's folder: the next upload looks it up again.
                Cache::forget($this->folderCacheKey($this->folderName($purpose)));

                throw $this->rejected();
            }

            $files[] = [...$file, 'id' => $fileIds[$index]];
        }

        $shared = array_values(array_filter($files, fn (array $file): bool => in_array($file['field'], self::SHARED_FIELDS, true)));

        $this->pool($shared, fn (PendingRequest $request, array $file) => $request
            ->withToken($token)
            ->post(self::DRIVE_API.'/'.rawurlencode($file['id']).'/permissions?supportsAllDrives=true', ['role' => 'reader', 'type' => 'anyone']));

        return $files;
    }

    /**
     * True when the ticket was given to whoever uploaded this capture's photo.
     */
    public function ownsCapture(string $ticket, string $clientUuid, CaptureType $type): bool
    {
        try {
            return $this->matches($this->readTicket($ticket), $clientUuid, $type, self::PURPOSE_CAPTURE);
        } catch (ValidationException) {
            return false;
        }
    }

    /**
     * @param  array<string, mixed>  $promised
     */
    private function matches(array $promised, string $clientUuid, CaptureType $type, string $purpose): bool
    {
        return ($promised['client_uuid'] ?? null) === $clientUuid
            && ($promised['type'] ?? null) === $type->value
            && ($promised['purpose'] ?? null) === $purpose;
    }

    private function folderName(string $purpose): string
    {
        return self::FOLDER_NAMES[$purpose].' '.now()->format('Y-m-d');
    }

    /**
     * Today's folder for this kind of file, made once and remembered.
     */
    private function folder(string $token, string $name): string
    {
        $key = $this->folderCacheKey($name);
        $cached = Cache::get($key);

        if (is_string($cached)) {
            return $cached;
        }

        return Cache::lock($key.'.lock', 60)->block(20, function () use ($token, $key, $name): string {
            $cached = Cache::get($key);

            if (is_string($cached)) {
                return $cached;
            }

            $folderId = $this->findFolder($token, $name) ?? $this->createFolder($token, $name);
            Cache::put($key, $folderId, now()->addHours(self::FOLDER_CACHE_HOURS));

            return $folderId;
        });
    }

    private function findFolder(string $token, string $name): ?string
    {
        $folderId = Http::withToken($token)
            ->acceptJson()
            ->connectTimeout(10)
            ->timeout(30)
            ->get(self::DRIVE_API, [
                'q' => sprintf(
                    "mimeType = 'application/vnd.google-apps.folder' and trashed = false and '%s' in parents and appProperties has { key='photobooth_folder' and value='%s' }",
                    addcslashes($this->parentFolderId(), "\\'"),
                    $name,
                ),
                'fields' => 'files(id)',
                'pageSize' => 1,
                'supportsAllDrives' => 'true',
                'includeItemsFromAllDrives' => 'true',
            ])
            ->throw()
            ->json('files.0.id');

        return is_string($folderId) && $folderId !== '' ? $folderId : null;
    }

    private function createFolder(string $token, string $name): string
    {
        $folderId = Http::withToken($token)
            ->acceptJson()
            ->connectTimeout(10)
            ->timeout(30)
            ->post(self::DRIVE_API.'?supportsAllDrives=true&fields=id', [
                'name' => $name,
                'mimeType' => 'application/vnd.google-apps.folder',
                'parents' => [$this->parentFolderId()],
                'appProperties' => ['photobooth_folder' => $name],
            ])
            ->throw()
            ->json('id');

        if (! is_string($folderId) || $folderId === '') {
            throw new RuntimeException('Google Drive did not return an ID for the photo folder.');
        }

        return $folderId;
    }

    private function parentFolderId(): string
    {
        return trim((string) config('services.google_drive.folder_id'));
    }

    private function folderCacheKey(string $name): string
    {
        return 'google-drive.folder.'.sha1($this->parentFolderId().'|'.$name);
    }

    /**
     * Names that keep one capture's files together in the day's folder.
     *
     * @param  list<array{field: string, mime: string, size: int}>  $files
     * @return list<string>
     */
    private function namesFor(string $clientUuid, array $files): array
    {
        $prefix = now()->format('His').'-'.substr($clientUuid, 0, 8);
        $shots = 0;
        $names = [];

        foreach ($files as $file) {
            $names[] = $prefix.match ($file['field']) {
                'media' => '.'.$this->extension($file['mime']),
                'poster' => '-poster.jpg',
                'signature' => '-signature.png',
                default => sprintf('-shot-%02d.jpg', ++$shots),
            };
        }

        return $names;
    }

    /**
     * Runs one Drive request per item at the same time; any failure fails them all.
     *
     * @template TItem
     *
     * @param  list<TItem>  $items
     * @param  callable(PendingRequest, TItem, int): mixed  $send
     * @return list<Response>
     */
    private function pool(array $items, callable $send, bool $missingIsRejected = false): array
    {
        $results = Http::pool(fn (Pool $pool): array => array_map(
            fn (mixed $item, int $index) => $send($pool->as((string) $index)->acceptJson()->connectTimeout(10)->timeout(30), $item, $index),
            $items,
            array_keys($items),
        ));

        $responses = [];

        foreach (array_keys($items) as $index) {
            $result = $results[(string) $index];

            if ($result instanceof Throwable) {
                throw $result;
            }

            if ($missingIsRejected && $result->notFound()) {
                throw $this->rejected();
            }

            $responses[] = $result->throw();
        }

        return $responses;
    }

    /**
     * @return array<string, mixed>
     */
    private function readTicket(string $ticket): array
    {
        try {
            return json_decode(Crypt::decryptString($ticket), true, flags: JSON_THROW_ON_ERROR);
        } catch (DecryptException|JsonException) {
            throw $this->rejected();
        }
    }

    private function rejected(): ValidationException
    {
        return ValidationException::withMessages(['ticket' => 'The upload to Google Drive could not be confirmed.']);
    }

    private function extension(string $mime): string
    {
        return match ($mime) {
            'image/jpeg' => 'jpg',
            'video/mp4' => 'mp4',
            'image/gif' => 'gif',
            default => 'webm',
        };
    }
}
