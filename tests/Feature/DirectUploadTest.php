<?php

use App\Jobs\BackupCaptureToGoogleDrive;
use App\Jobs\BuildMosaic;
use App\Jobs\GenerateCaptureDerivatives;
use App\Models\Album;
use App\Models\Capture;
use App\Models\Mosaic;
use App\Services\GoogleDriveBackup;
use Database\Seeders\LayoutSeeder;
use Illuminate\Http\Client\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

beforeEach(function () {
    config()->set('services.google_drive', [
        'backup_enabled' => true,
        'client_id' => 'client-id',
        'client_secret' => 'client-secret',
        'refresh_token' => 'refresh-token',
        'folder_id' => 'wedding-folder',
    ]);
    config()->set('photobooth.storage', 'drive');
    config()->set('photobooth.direct_upload', true);

    Cache::flush();
});

it('gives the phone one upload link per file, bound to its origin', function () {
    fakeDirectDrive();

    $response = $this->postJson('/api/direct-uploads', directUploadPayload(), ['Origin' => 'https://booth.test']);

    $response->assertCreated()
        ->assertJsonPath('data.mode', 'drive')
        ->assertJsonPath('data.urls', ['https://upload.test/1', 'https://upload.test/2']);
    Http::assertSent(fn (Request $request): bool => str_contains($request->url(), 'uploadType=resumable')
        && $request->hasHeader('Origin', 'https://booth.test')
        && $request->hasHeader('X-Upload-Content-Length', '900')
        && $request['parents'] === ['capture-folder']);
});

it('reuses the day folder instead of making one per photo', function () {
    fakeDirectDrive();

    $this->postJson('/api/direct-uploads', directUploadPayload())->assertCreated();
    $this->postJson('/api/direct-uploads', directUploadPayload())->assertCreated();

    $foldersMade = Http::recorded(fn (Request $request): bool => ($request->data()['mimeType'] ?? null) === 'application/vnd.google-apps.folder');
    expect($foldersMade)->toHaveCount(1);
});

it('makes a new day folder after the old one was deleted in Drive', function () {
    Http::preventStrayRequests();
    $folders = 0;
    Http::fake(function (Request $request) use (&$folders) {
        return match (true) {
            $request->url() === 'https://oauth2.googleapis.com/token' => Http::response(['access_token' => 'access-token']),
            str_contains($request->url(), '/upload/') => Http::response([], $request['parents'] === ['folder-1'] ? 404 : 200, ['Location' => 'https://upload.test/1']),
            $request->method() === 'GET' => Http::response(['files' => []]),
            default => Http::response(['id' => 'folder-'.++$folders]),
        };
    });

    $this->postJson('/api/direct-uploads', directUploadPayload())->assertServiceUnavailable();

    $this->postJson('/api/direct-uploads', directUploadPayload())->assertCreated();
});

it('tells the phone to use the server when direct uploads are off', function () {
    config()->set('photobooth.direct_upload', false);
    Http::preventStrayRequests();

    $this->postJson('/api/direct-uploads', directUploadPayload())
        ->assertOk()
        ->assertExactJson(['data' => ['mode' => 'server']]);
});

it('tells the phone to use the server for a capture that is already saved', function () {
    Http::preventStrayRequests();
    $capture = Capture::factory()->create();

    $this->postJson('/api/direct-uploads', directUploadPayload($capture->client_uuid))->assertJsonPath('data.mode', 'server');
});

it('returns 503 when Drive cannot open the upload', function () {
    Http::preventStrayRequests();
    Http::fake([
        'https://oauth2.googleapis.com/token' => Http::response(['access_token' => 'access-token']),
        'https://www.googleapis.com/*' => Http::response([], 500),
    ]);

    $this->postJson('/api/direct-uploads', directUploadPayload())->assertServiceUnavailable();
});

it('rejects files the booth would not accept', function (array $files, string $field, string $message) {
    Http::preventStrayRequests();

    $response = $this->postJson('/api/direct-uploads', ['client_uuid' => (string) Str::uuid(), 'type' => 'collage', 'files' => $files]);

    $response->assertUnprocessable();
    expect($response->json('errors')[$field])->toBe([$message]);
})->with([
    'a file type that is not a photo' => [[['field' => 'media', 'mime' => 'text/html', 'size' => 10]], 'files.0.mime', 'This kind of file cannot be saved.'],
    'a collage over 12 MB' => [[['field' => 'media', 'mime' => 'image/jpeg', 'size' => 12_582_913]], 'files.0.size', 'This file is too large to save.'],
    'no photo' => [[['field' => 'signature', 'mime' => 'image/png', 'size' => 10]], 'files', 'The photo files are incomplete.'],
]);

it('saves a directly uploaded collage without storing anything on the server', function () {
    Storage::fake('public');
    Queue::fake([BackupCaptureToGoogleDrive::class, GenerateCaptureDerivatives::class]);
    $this->seed(LayoutSeeder::class);
    $clientUuid = (string) Str::uuid();
    $albumUuid = (string) Str::uuid();
    fakeDirectDrive($clientUuid);
    $ticket = $this->postJson('/api/direct-uploads', directUploadPayload($clientUuid))->json('data.ticket');

    $response = $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $ticket, [
        'album_client_uuid' => $albumUuid,
        'dominant_color' => '#a1b2c3',
    ]));

    $response->assertCreated()
        ->assertJsonPath('data.width', 600)
        ->assertJsonPath('data.dominant_color', '#a1b2c3')
        ->assertJsonPath('data.urls.thumb', 'https://lh3.googleusercontent.com/d/file-1=w520');
    $capture = Capture::query()->with('shots')->sole();
    expect($capture->isStoredInDrive())->toBeTrue()
        ->and($capture->drive_folder_id)->toBeNull()
        ->and($capture->size_bytes)->toBe(900)
        ->and($capture->driveFileId($capture->media_path))->toBe('file-1')
        ->and($capture->driveFileId($capture->signature_path))->toBe('file-3');
    expect(Album::query()->where('client_uuid', $albumUuid)->value('captures_count'))->toBe(1);
    expect(Storage::disk('public')->allFiles())->toBe([]);
    Queue::assertNothingPushed();
    $this->getJson('/api/gallery')->assertJsonPath('data.0.uuid', $capture->uuid);
});

it('adds raw shots after the photo, and keeps them private', function () {
    Storage::fake('public');
    $this->seed(LayoutSeeder::class);
    $clientUuid = (string) Str::uuid();
    fakeDirectDrive($clientUuid);
    $ticket = $this->postJson('/api/direct-uploads', directUploadPayload($clientUuid))->json('data.ticket');
    $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $ticket))->assertCreated();
    $shotsTicket = $this->postJson('/api/direct-uploads', directShotsPayload($clientUuid, $ticket))->assertCreated()->json('data.ticket');

    $response = $this->postJson('/api/direct-captures/shots', ['client_uuid' => $clientUuid, 'ticket' => $shotsTicket, 'file_ids' => ['file-2']]);

    $response->assertOk()->assertJsonPath('data.shots', 1);
    $capture = Capture::query()->with('shots')->sole();
    expect($capture->driveFileId($capture->shots->sole()->image_path))->toBe('file-2')
        ->and($capture->driveFileId($capture->media_path))->toBe('file-1');
    Http::assertSent(fn (Request $request): bool => str_contains($request->url(), '/files/file-1/permissions'));
    Http::assertSent(fn (Request $request): bool => str_contains($request->url(), '/files/file-3/permissions'));
    Http::assertNotSent(fn (Request $request): bool => str_contains($request->url(), '/files/file-2/permissions'));
});

it('does not add raw shots twice', function () {
    Storage::fake('public');
    $this->seed(LayoutSeeder::class);
    $clientUuid = (string) Str::uuid();
    fakeDirectDrive($clientUuid);
    $ticket = $this->postJson('/api/direct-uploads', directUploadPayload($clientUuid))->json('data.ticket');
    $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $ticket));
    $shots = ['client_uuid' => $clientUuid, 'ticket' => $this->postJson('/api/direct-uploads', directShotsPayload($clientUuid, $ticket))->json('data.ticket'), 'file_ids' => ['file-2']];
    $this->postJson('/api/direct-captures/shots', $shots)->assertOk();

    $this->postJson('/api/direct-captures/shots', $shots)->assertOk()->assertJsonPath('data.shots', 1);

    $this->postJson('/api/direct-uploads', directShotsPayload($clientUuid, $ticket))->assertConflict();
});

it('returns 404 for raw shots from someone who did not upload the photo', function () {
    Http::preventStrayRequests();
    $capture = Capture::factory()->storedInDrive()->create();

    $this->postJson('/api/direct-uploads', directShotsPayload($capture->client_uuid, 'forged'))->assertNotFound();
});

it('rejects a raw-shots ticket used to save a photo', function () {
    $this->seed(LayoutSeeder::class);
    $clientUuid = (string) Str::uuid();
    fakeDirectDrive($clientUuid);
    $ticket = $this->postJson('/api/direct-uploads', directUploadPayload($clientUuid))->json('data.ticket');
    $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $ticket));
    $shotsTicket = $this->postJson('/api/direct-uploads', directShotsPayload($clientUuid, $ticket))->json('data.ticket');
    Capture::query()->sole()->delete();

    $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $shotsTicket, ['file_ids' => ['file-2']]))->assertUnprocessable();

    expect(Capture::query()->count())->toBe(0);
});

it('trashes only its own files when a directly uploaded capture is deleted', function () {
    Storage::fake('public');
    $capture = Capture::factory()->storedInDrive()->create(['drive_folder_id' => null]);
    Http::preventStrayRequests();
    Http::fake([
        'https://oauth2.googleapis.com/token' => Http::response(['access_token' => 'access-token']),
        'https://www.googleapis.com/drive/v3/files/drive-media*' => Http::response(['id' => 'drive-media']),
    ]);

    $this->deleteJson('/api/admin/captures/'.$capture->uuid, [], adminHeaders())->assertNoContent();

    $this->assertModelMissing($capture);
    Http::assertSent(fn (Request $request): bool => str_contains($request->url(), '/files/drive-media') && $request['trashed'] === true);
});

it('does not count showing a photo through the server as a download', function () {
    Storage::fake('public');
    $capture = Capture::factory()->create();
    Storage::disk('public')->put($capture->media_path, 'jpeg');

    $this->get('/api/captures/'.$capture->uuid.'/download?view=1')->assertOk();

    expect($capture->refresh()->downloads)->toBe(0);
});

it('answers a retried confirmation with the stored capture', function () {
    Storage::fake('public');
    $this->seed(LayoutSeeder::class);
    $clientUuid = (string) Str::uuid();
    fakeDirectDrive($clientUuid);
    $ticket = $this->postJson('/api/direct-uploads', directUploadPayload($clientUuid))->json('data.ticket');
    $first = $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $ticket));

    $second = $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $ticket));

    $second->assertOk()->assertJsonPath('data.uuid', $first->json('data.uuid'));
    expect(Capture::query()->count())->toBe(1);
});

it('rejects a Drive file that is not the one promised', function (array $tampered) {
    $this->seed(LayoutSeeder::class);
    $clientUuid = (string) Str::uuid();
    fakeDirectDrive($clientUuid, $tampered);
    $ticket = $this->postJson('/api/direct-uploads', directUploadPayload($clientUuid))->json('data.ticket');

    $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $ticket))
        ->assertUnprocessable()
        ->assertJsonValidationErrors(['ticket' => 'The upload to Google Drive could not be confirmed.']);

    expect(Capture::query()->count())->toBe(0);
    Http::assertNotSent(fn (Request $request): bool => str_contains($request->url(), '/permissions'));
})->with([
    'another folder' => [['parents' => ['private-folder']]],
    'another size' => [['size' => '1']],
    'another type' => [['mimeType' => 'text/html']],
    'another capture' => [['appProperties' => ['photobooth_client_uuid' => 'someone-else']]],
    'a trashed file' => [['trashed' => true]],
]);

it('looks the day folder up again after a file turned out to be trashed', function () {
    $this->seed(LayoutSeeder::class);
    $clientUuid = (string) Str::uuid();
    fakeDirectDrive($clientUuid, ['trashed' => true]);
    $ticket = $this->postJson('/api/direct-uploads', directUploadPayload($clientUuid))->json('data.ticket');
    $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $ticket))->assertUnprocessable();

    $this->postJson('/api/direct-uploads', directUploadPayload())->assertCreated();

    $lookups = Http::recorded(fn (Request $request): bool => $request->method() === 'GET' && str_contains($request->url(), 'photobooth_folder'));
    expect($lookups)->toHaveCount(2);
});

it('rejects a ticket that belongs to another capture', function () {
    $this->seed(LayoutSeeder::class);
    fakeDirectDrive();
    $ticket = $this->postJson('/api/direct-uploads', directUploadPayload())->json('data.ticket');

    $this->postJson('/api/direct-captures', directCapturePayload((string) Str::uuid(), $ticket))->assertUnprocessable();

    expect(Capture::query()->count())->toBe(0);
});

it('rejects a forged ticket', function () {
    $this->seed(LayoutSeeder::class);
    Http::preventStrayRequests();

    $this->postJson('/api/direct-captures', directCapturePayload((string) Str::uuid(), 'forged'))
        ->assertUnprocessable()
        ->assertJsonValidationErrors(['ticket']);
});

it('returns 503 when Drive cannot confirm the upload, so the phone tries again', function () {
    $this->seed(LayoutSeeder::class);
    $clientUuid = (string) Str::uuid();
    fakeDirectDrive($clientUuid, status: 500);
    $ticket = $this->postJson('/api/direct-uploads', directUploadPayload($clientUuid))->json('data.ticket');

    $this->postJson('/api/direct-captures', directCapturePayload($clientUuid, $ticket))->assertServiceUnavailable();

    expect(Capture::query()->count())->toBe(0);
});

it('returns 503 for a server upload when too much already waits for Drive', function () {
    Storage::fake('public');
    $this->seed(LayoutSeeder::class);
    config()->set('photobooth.fallback_max_mb', 1);
    Capture::factory()->create(['size_bytes' => 1024 * 1024]);

    $this->post('/api/captures', collagePayload(), ['Accept' => 'application/json'])->assertServiceUnavailable();

    expect(Storage::disk('public')->allFiles())->toBe([]);
});

it('accepts a server upload while there is room', function () {
    Storage::fake('public');
    Queue::fake([BackupCaptureToGoogleDrive::class]);
    $this->seed(LayoutSeeder::class);
    config()->set('photobooth.fallback_max_mb', 1);
    Capture::factory()->create(['size_bytes' => 1024]);

    $this->post('/api/captures', collagePayload(), ['Accept' => 'application/json'])->assertCreated();

    Queue::assertPushed(BackupCaptureToGoogleDrive::class);
});

it('moves a file over 5 MB to Drive with a resumable upload', function () {
    Storage::fake('public');
    $capture = Capture::factory()->boomerang()->create(['thumb_path' => 'thumbs/one.jpg']);
    Storage::disk('public')->put($capture->media_path, str_repeat('x', 5 * 1024 * 1024 + 1));
    Storage::disk('public')->put($capture->poster_path, 'jpeg');
    Http::preventStrayRequests();
    Http::fake(fn (Request $request) => match (true) {
        $request->url() === 'https://oauth2.googleapis.com/token' => Http::response(['access_token' => 'access-token']),
        $request->url() === 'https://upload.test/big' => Http::response(['id' => 'big-file']),
        str_contains($request->url(), 'uploadType=resumable') => Http::response('', 200, ['Location' => 'https://upload.test/big']),
        str_contains($request->url(), 'uploadType=multipart') => Http::response(['id' => 'small-file']),
        $request->method() === 'GET' => Http::response(['files' => []]),
        default => Http::response(['id' => 'capture-folder']),
    });

    (new BackupCaptureToGoogleDrive($capture))->handle(app(GoogleDriveBackup::class));

    expect($capture->refresh()->drive_files)->toBe([
        $capture->media_path => 'big-file',
        $capture->poster_path => 'small-file',
    ]);
});

it('uses directly uploaded collages in the mosaic', function () {
    Storage::fake('public');
    Storage::fake('local');
    config()->set('photobooth.mosaic', ['cols' => 6, 'rows' => 9, 'tile' => 20, 'overlay' => 25, 'max_tiles' => 50]);
    Capture::factory()->storedInDrive()->create(['thumb_path' => null, 'preview_path' => null]);
    Storage::disk('local')->put('mosaics/source.jpg', UploadedFile::fake()->image('couple.jpg', 300, 450)->getContent());
    $mosaic = Mosaic::query()->create(['source_path' => 'mosaics/source.jpg', 'status' => Mosaic::STATUS_PENDING]);
    Http::preventStrayRequests();
    Http::fake(['https://lh3.googleusercontent.com/d/drive-media=w20' => Http::response(UploadedFile::fake()->image('t.jpg', 20, 30)->getContent())]);

    (new BuildMosaic($mosaic))->handle();

    expect($mosaic->refresh()->tiles)->toBe(1);
});

/**
 * @return array<string, mixed>
 */
function directUploadPayload(?string $clientUuid = null): array
{
    return [
        'client_uuid' => $clientUuid ?? (string) Str::uuid(),
        'type' => 'collage',
        'files' => [
            ['field' => 'media', 'mime' => 'image/jpeg', 'size' => 900],
            ['field' => 'signature', 'mime' => 'image/png', 'size' => 100],
        ],
    ];
}

/**
 * @return array<string, mixed>
 */
function directShotsPayload(string $clientUuid, string $captureTicket): array
{
    return [
        'client_uuid' => $clientUuid,
        'type' => 'collage',
        'capture_ticket' => $captureTicket,
        'files' => [['field' => 'shots[]', 'mime' => 'image/jpeg', 'size' => 300]],
    ];
}

/**
 * @param  array<string, mixed>  $overrides
 * @return array<string, mixed>
 */
function directCapturePayload(string $clientUuid, string $ticket, array $overrides = []): array
{
    return [
        'client_uuid' => $clientUuid,
        'type' => 'collage',
        'layout' => 'photo-strip-3',
        'look' => 'ivory',
        'camera' => 'front',
        'width' => 600,
        'height' => 1800,
        'ticket' => $ticket,
        'file_ids' => ['file-1', 'file-3'],
        ...$overrides,
    ];
}

/**
 * Drive with upload links 1, 2, 3… and files file-1 (photo), file-2 (shot) and
 * file-3 (signature); $tampered changes what Drive reports about the photo.
 *
 * @param  array<string, mixed>  $tampered
 */
function fakeDirectDrive(string $clientUuid = '', array $tampered = [], int $status = 200): void
{
    $links = 0;
    $files = [
        'file-1' => ['size' => '900', 'mimeType' => 'image/jpeg', ...$tampered],
        'file-2' => ['size' => '300', 'mimeType' => 'image/jpeg'],
        'file-3' => ['size' => '100', 'mimeType' => 'image/png'],
    ];

    Http::preventStrayRequests();
    Http::fake(function (Request $request) use (&$links, $files, $clientUuid, $status) {
        $path = (string) parse_url($request->url(), PHP_URL_PATH);
        $fileId = basename($path);

        return match (true) {
            $request->url() === 'https://oauth2.googleapis.com/token' => Http::response(['access_token' => 'access-token']),
            str_starts_with($path, '/upload/') => Http::response('', 200, ['Location' => 'https://upload.test/'.++$links]),
            str_ends_with($path, '/permissions') => Http::response(['id' => 'anyoneWithLink']),
            $request->method() === 'GET' && $fileId === 'files' => Http::response(['files' => []]),
            $request->method() === 'GET' => Http::response([
                'id' => $fileId,
                'parents' => ['capture-folder'],
                'trashed' => false,
                'appProperties' => ['photobooth_client_uuid' => $clientUuid],
                ...$files[$fileId],
            ], $status),
            default => Http::response(['id' => 'capture-folder']),
        };
    });
}
