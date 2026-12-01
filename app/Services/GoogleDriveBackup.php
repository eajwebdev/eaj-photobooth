<?php

namespace App\Services;

use App\Models\Capture;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\PendingRequest;
use Illuminate\Http\Client\RequestException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use JsonException;
use Psr\Http\Message\StreamInterface;
use RuntimeException;
use Throwable;

class GoogleDriveBackup
{
    private const DRIVE_API = 'https://www.googleapis.com/drive/v3';

    private const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

    private const TOKEN_URL = 'https://oauth2.googleapis.com/token';

    private const FOLDER_MIME = 'application/vnd.google-apps.folder';

    /** Google accepts multipart uploads up to 5 MB; larger files are sent as resumable uploads. */
    private const MULTIPART_MAX_BYTES = 5 * 1024 * 1024;

    /**
     * The .env name behind each services.google_drive key.
     */
    private const ENV_NAMES = [
        'client_id' => 'GOOGLE_DRIVE_CLIENT_ID',
        'client_secret' => 'GOOGLE_DRIVE_CLIENT_SECRET',
        'refresh_token' => 'GOOGLE_DRIVE_REFRESH_TOKEN',
        'folder_id' => 'GOOGLE_DRIVE_FOLDER_ID',
    ];

    public function enabled(): bool
    {
        return (bool) config('services.google_drive.backup_enabled');
    }

    public function configured(): bool
    {
        return $this->enabled()
            && $this->configurationValue('client_id') !== null
            && $this->configurationValue('client_secret') !== null
            && $this->configurationValue('refresh_token') !== null
            && $this->configurationValue('folder_id') !== null;
    }

    /**
     * True when photos are moved to Drive and served from there.
     */
    public function storesPhotos(): bool
    {
        return config('photobooth.storage') === 'drive' && $this->configured();
    }

    /**
     * True when phones send photos straight to Drive.
     */
    public function acceptsDirectUploads(): bool
    {
        return (bool) config('photobooth.direct_upload') && $this->storesPhotos();
    }

    /**
     * Copies the capture's files into its own Drive folder. In Drive storage
     * mode the files guests see (photo, poster, signature) are also made
     * viewable by link so phones can load them straight from Google.
     *
     * @return array{folder_id: string, files: array<string, string>}
     */
    public function backup(Capture $capture): array
    {
        if (! $this->configured()) {
            throw new RuntimeException('Google Drive backup is enabled but its OAuth credentials or folder ID are incomplete.');
        }

        $capture->loadMissing('shots');
        $folderId = $capture->drive_folder_id ?: $this->findOrCreateCaptureFolder($capture);
        $shareable = array_filter([$capture->media_path, $capture->poster_path, $capture->signature_path]);
        $files = [];

        foreach ($this->filesFor($capture) as $file) {
            $fileId = $capture->driveFileId($file['path'])
                ?? $this->uploadOnce($folderId, $file['path'], $file['name'], $capture->uuid);

            if ($this->storesPhotos() && in_array($file['path'], $shareable, true)) {
                $this->shareWithAnyoneWithLink($fileId);
            }

            $files[$file['path']] = $fileId;
        }

        return ['folder_id' => $folderId, 'files' => $files];
    }

    /**
     * The original bytes of a Drive file, as a stream for large downloads.
     */
    public function download(string $fileId): StreamInterface
    {
        return $this->request()
            ->withOptions(['stream' => true])
            ->get(self::DRIVE_API.'/files/'.rawurlencode($fileId), ['alt' => 'media', 'supportsAllDrives' => 'true'])
            ->throw()
            ->toPsrResponse()
            ->getBody();
    }

    /**
     * Moves a Drive file or folder (with everything inside) to the Drive trash,
     * where it can still be restored for 30 days.
     */
    public function trash(string $fileId): void
    {
        $this->request()
            ->patch(self::DRIVE_API.'/files/'.rawurlencode($fileId).'?supportsAllDrives=true', ['trashed' => true])
            ->throw();
    }

    /**
     * Signs in to Google and opens the backup folder, bypassing the cached
     * access token. Returns null when backups can run, otherwise what is wrong.
     */
    public function check(): ?string
    {
        if (! $this->enabled()) {
            return 'Google Drive backup is switched off. Set GOOGLE_DRIVE_BACKUP_ENABLED=true in .env.';
        }

        $missing = array_values(array_filter(
            self::ENV_NAMES,
            fn (string $envName, string $key): bool => $this->configurationValue($key) === null,
            ARRAY_FILTER_USE_BOTH,
        ));

        if ($missing !== []) {
            return 'Missing in .env: '.implode(', ', $missing).'.';
        }

        try {
            $folder = Http::withToken($this->requestAccessToken())
                ->acceptJson()
                ->timeout(30)
                ->connectTimeout(15)
                ->get(self::DRIVE_API.'/files/'.rawurlencode((string) $this->configurationValue('folder_id')), [
                    'fields' => 'id,mimeType,trashed,capabilities(canAddChildren)',
                    'supportsAllDrives' => 'true',
                ])
                ->throw();
        } catch (Throwable $exception) {
            return $this->explain($exception);
        }

        return match (true) {
            $folder->json('mimeType') !== self::FOLDER_MIME => 'GOOGLE_DRIVE_FOLDER_ID points to a file, not a folder. Open the folder in Google Drive and copy the ID from the address bar.',
            $folder->json('trashed') === true => 'The backup folder is in the Google Drive trash. Restore it, or create a new folder and update GOOGLE_DRIVE_FOLDER_ID.',
            $folder->json('capabilities.canAddChildren') !== true => 'This Google account cannot add files to the backup folder. Use a folder it owns, or share the folder with it as Editor.',
            default => null,
        };
    }

    /**
     * Turns a failed backup into a sentence staff can act on.
     */
    public function explain(Throwable $exception): string
    {
        if ($exception instanceof ConnectionException) {
            return 'Could not reach Google. Check the server’s internet connection. The backup retries automatically.';
        }

        if (! $exception instanceof RequestException) {
            return $exception->getMessage();
        }

        $response = $exception->response;
        $loginError = $response->json('error');

        // The token endpoint answers with a string code; Drive with an error object.
        if (is_string($loginError)) {
            return match ($loginError) {
                'unauthorized_client' => 'Google rejected the login: GOOGLE_DRIVE_REFRESH_TOKEN was created with a different OAuth client than GOOGLE_DRIVE_CLIENT_ID. Create a new refresh token with this client, or use the client it was created with.',
                'invalid_grant' => 'Google refused GOOGLE_DRIVE_REFRESH_TOKEN: it expired or its access was removed. Create a new refresh token in the OAuth Playground.',
                'invalid_client' => 'Google does not recognise GOOGLE_DRIVE_CLIENT_ID or GOOGLE_DRIVE_CLIENT_SECRET. Copy both again from Google Cloud → Clients.',
                default => "Google refused the login ({$loginError}).",
            };
        }

        $status = $response->status();
        $reason = $response->json('error.errors.0.reason');

        return match (true) {
            $status === 404 => 'The backup folder was not found. Check GOOGLE_DRIVE_FOLDER_ID, and that the folder belongs to the Google account that created the refresh token.',
            $reason === 'storageQuotaExceeded' => 'Google Drive is full. Free up space in the Google account or buy more storage.',
            $status === 429 || in_array($reason, ['rateLimitExceeded', 'userRateLimitExceeded'], true) => 'Google Drive is receiving too many uploads at once. The backup retries automatically.',
            $status === 403 => 'This Google account cannot add files to the backup folder. Use a folder it owns, or share the folder with it as Editor.',
            $status === 401 => 'Google refused the access token. Run the connection test again; if it keeps failing, create a new refresh token.',
            default => sprintf('Google Drive returned HTTP %d: %s', $status, $response->json('error.message') ?? 'no details'),
        };
    }

    private function findOrCreateCaptureFolder(Capture $capture): string
    {
        $parentId = $this->configurationValue('folder_id');
        $query = sprintf(
            "mimeType = 'application/vnd.google-apps.folder' and trashed = false and '%s' in parents and appProperties has { key='photobooth_capture_uuid' and value='%s' }",
            $this->escapeQueryValue((string) $parentId),
            $this->escapeQueryValue($capture->uuid),
        );

        $existing = $this->request()->get(self::DRIVE_API.'/files', [
            'q' => $query,
            'fields' => 'files(id)',
            'pageSize' => 1,
            'spaces' => 'drive',
            'supportsAllDrives' => 'true',
            'includeItemsFromAllDrives' => 'true',
        ])->throw()->json('files.0.id');

        if (is_string($existing) && $existing !== '') {
            return $existing;
        }

        $name = sprintf(
            '%s - %04d - %s',
            $capture->created_at?->format('Y-m-d') ?? now()->format('Y-m-d'),
            $capture->id,
            $capture->type->value,
        );

        $folderId = $this->request()->post(self::DRIVE_API.'/files?supportsAllDrives=true&fields=id', [
            'name' => $name,
            'mimeType' => 'application/vnd.google-apps.folder',
            'parents' => [$parentId],
            'appProperties' => [
                'photobooth_capture_uuid' => $capture->uuid,
            ],
        ])->throw()->json('id');

        if (! is_string($folderId) || $folderId === '') {
            throw new RuntimeException('Google Drive did not return an ID for the capture folder.');
        }

        return $folderId;
    }

    /**
     * @return list<array{path: string, name: string}>
     */
    private function filesFor(Capture $capture): array
    {
        $extension = pathinfo($capture->media_path, PATHINFO_EXTENSION) ?: 'bin';
        $files = [[
            'path' => $capture->media_path,
            'name' => sprintf('capture-%04d.%s', $capture->id, $extension),
        ]];

        if ($capture->poster_path !== null) {
            $files[] = ['path' => $capture->poster_path, 'name' => 'poster.jpg'];
        }

        if ($capture->signature_path !== null) {
            $files[] = ['path' => $capture->signature_path, 'name' => 'signature.png'];
        }

        foreach ($capture->shots as $shot) {
            $files[] = [
                'path' => $shot->image_path,
                'name' => sprintf('shot-%02d.jpg', $shot->position),
            ];
        }

        return $files;
    }

    /**
     * Uploads a local file unless an earlier attempt already did, and returns its Drive ID.
     */
    private function uploadOnce(string $folderId, string $path, string $name, string $captureUuid): string
    {
        $disk = Storage::disk('public');
        $sourceHash = sha1($path);
        $query = sprintf(
            "trashed = false and '%s' in parents and appProperties has { key='photobooth_source_hash' and value='%s' }",
            $this->escapeQueryValue($folderId),
            $sourceHash,
        );

        $existing = $this->request()->get(self::DRIVE_API.'/files', [
            'q' => $query,
            'fields' => 'files(id)',
            'pageSize' => 1,
            'spaces' => 'drive',
            'supportsAllDrives' => 'true',
            'includeItemsFromAllDrives' => 'true',
        ])->throw()->json('files.0.id');

        if (is_string($existing) && $existing !== '') {
            return $existing;
        }

        if (! $disk->exists($path)) {
            throw new RuntimeException("The local backup source is missing: {$path}");
        }

        $mime = $disk->mimeType($path) ?: 'application/octet-stream';
        $metadata = [
            'name' => $name,
            'parents' => [$folderId],
            'appProperties' => [
                'photobooth_capture_uuid' => $captureUuid,
                'photobooth_source_hash' => $sourceHash,
            ],
        ];

        $bytes = (string) $disk->get($path);

        return strlen($bytes) > self::MULTIPART_MAX_BYTES
            ? $this->resumableUpload($metadata, $mime, $bytes)
            : $this->multipartUpload($metadata, $mime, $bytes);
    }

    /**
     * @param  array<string, mixed>  $metadata
     */
    private function resumableUpload(array $metadata, string $mime, string $bytes): string
    {
        $session = $this->request()
            ->withHeaders(['X-Upload-Content-Type' => $mime, 'X-Upload-Content-Length' => (string) strlen($bytes)])
            ->post(self::DRIVE_UPLOAD_API.'/files?uploadType=resumable&supportsAllDrives=true&fields=id', $metadata)
            ->throw()
            ->header('Location');

        if ($session === '') {
            throw new RuntimeException('Google Drive did not return an upload link.');
        }

        $fileId = $this->request()->withBody($bytes, $mime)->put($session)->throw()->json('id');

        if (! is_string($fileId) || $fileId === '') {
            throw new RuntimeException('Google Drive did not return an ID for an uploaded file.');
        }

        return $fileId;
    }

    /**
     * Lets anyone holding the file's (unguessable) link view it, which is what
     * allows phones to load it from Google's image servers.
     */
    private function shareWithAnyoneWithLink(string $fileId): void
    {
        $this->request()
            ->post(self::DRIVE_API.'/files/'.rawurlencode($fileId).'/permissions?supportsAllDrives=true', [
                'role' => 'reader',
                'type' => 'anyone',
            ])
            ->throw();
    }

    /**
     * @param  array<string, mixed>  $metadata
     *
     * @throws JsonException
     */
    private function multipartUpload(array $metadata, string $mime, string $bytes): string
    {
        $boundary = 'photobooth_'.Str::random(32);
        $body = "--{$boundary}\r\n"
            ."Content-Type: application/json; charset=UTF-8\r\n\r\n"
            .json_encode($metadata, JSON_THROW_ON_ERROR)."\r\n"
            ."--{$boundary}\r\n"
            ."Content-Type: {$mime}\r\n\r\n"
            .$bytes."\r\n"
            ."--{$boundary}--";

        $fileId = $this->request()
            ->withBody($body, "multipart/related; boundary={$boundary}")
            ->post(self::DRIVE_UPLOAD_API.'/files?uploadType=multipart&supportsAllDrives=true&fields=id')
            ->throw()
            ->json('id');

        if (! is_string($fileId) || $fileId === '') {
            throw new RuntimeException('Google Drive did not return an ID for an uploaded file.');
        }

        return $fileId;
    }

    private function request(): PendingRequest
    {
        return Http::withToken($this->accessToken())
            ->acceptJson()
            ->asJson()
            ->timeout(120)
            ->connectTimeout(15)
            ->retry(3, 500, throw: false);
    }

    public function accessToken(): string
    {
        $clientId = (string) $this->configurationValue('client_id');

        return Cache::remember(
            'google-drive.access-token.'.sha1($clientId),
            now()->addMinutes(50),
            fn (): string => $this->requestAccessToken(),
        );
    }

    private function requestAccessToken(): string
    {
        $response = Http::asForm()
            ->acceptJson()
            ->timeout(30)
            ->retry(3, 500, throw: false)
            ->post(self::TOKEN_URL, [
                'client_id' => $this->configurationValue('client_id'),
                'client_secret' => $this->configurationValue('client_secret'),
                'refresh_token' => $this->configurationValue('refresh_token'),
                'grant_type' => 'refresh_token',
            ])
            ->throw();

        $token = $response->json('access_token');

        if (! is_string($token) || $token === '') {
            throw new RuntimeException('Google OAuth did not return an access token.');
        }

        return $token;
    }

    private function configurationValue(string $key): ?string
    {
        $value = config("services.google_drive.{$key}");

        return is_string($value) && trim($value) !== '' ? trim($value) : null;
    }

    private function escapeQueryValue(string $value): string
    {
        return str_replace(['\\', "'"], ['\\\\', "\\'"], $value);
    }
}
