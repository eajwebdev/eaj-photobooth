<?php

use App\Jobs\BackupCaptureToGoogleDrive;
use App\Jobs\GenerateCaptureDerivatives;
use App\Models\Capture;
use App\Models\Export;
use App\Services\GoogleDriveBackup;
use App\Services\ImageDerivatives;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;

beforeEach(function () {
    config()->set('services.google_drive', [
        'backup_enabled' => true,
        'client_id' => 'client-id',
        'client_secret' => 'client-secret',
        'refresh_token' => 'refresh-token',
        'folder_id' => 'wedding-folder',
    ]);
    config()->set('photobooth.storage', 'drive');
});

it('deletes leftover server copies of photos that live in Drive', function () {
    Storage::fake('public');
    Storage::fake('local');
    $capture = Capture::factory()->storedInDrive()->create();
    $shot = "shots/20261212/{$capture->uuid}/1.jpg";
    $capture->shots()->create(['position' => 1, 'image_path' => $shot]);
    $capture->update(['drive_files' => [$capture->media_path => 'drive-media', $shot => 'drive-shot']]);
    $paths = [$capture->media_path, $capture->thumb_path, $capture->preview_path, $shot];
    foreach ($paths as $path) {
        Storage::disk('public')->put($path, 'jpeg');
    }

    $this->artisan('photobooth:free-storage')
        ->expectsOutput('Deleted 4 leftover photo file(s).')
        ->assertSuccessful();

    Storage::disk('public')->assertMissing([...$paths, dirname($shot)]);
});

it('keeps photos that are still waiting to move to Drive', function () {
    Storage::fake('public');
    Storage::fake('local');
    $capture = Capture::factory()->create(['drive_backup_status' => Capture::DRIVE_BACKUP_PENDING]);
    Storage::disk('public')->put($capture->media_path, 'jpeg');

    $this->artisan('photobooth:free-storage')->assertSuccessful();

    Storage::disk('public')->assertExists($capture->media_path);
});

it('keeps an original that has no copy in Drive', function () {
    Storage::fake('public');
    Storage::fake('local');
    $capture = Capture::factory()->storedInDrive()->create();
    $shot = "shots/20261212/{$capture->uuid}/1.jpg";
    $capture->shots()->create(['position' => 1, 'image_path' => $shot]);
    Storage::disk('public')->put($shot, 'jpeg');

    $this->artisan('photobooth:free-storage')->assertSuccessful();

    Storage::disk('public')->assertExists($shot);
});

it('deletes exports after a day and keeps newer ones', function () {
    Storage::fake('public');
    $local = Storage::fake('local');
    $old = Export::query()->create(['uuid' => fake()->uuid(), 'kind' => 'archive', 'status' => Export::STATUS_READY, 'path' => 'exports/old.zip']);
    $old->forceFill(['updated_at' => now()->subHours(25)])->saveQuietly();
    $recent = Export::query()->create(['uuid' => fake()->uuid(), 'kind' => 'archive', 'status' => Export::STATUS_READY, 'path' => 'exports/recent.zip']);
    $local->put('exports/old.zip', 'zip');
    $local->put('exports/recent.zip', 'zip');
    touch($local->path('exports/old.zip'), now()->subHours(25)->getTimestamp());

    $this->artisan('photobooth:free-storage')->assertSuccessful();

    $local->assertMissing('exports/old.zip');
    $local->assertExists('exports/recent.zip');
    $this->assertDatabaseHas('exports', ['id' => $old->id, 'status' => Export::STATUS_FAILED, 'path' => null]);
    $this->assertDatabaseHas('exports', ['id' => $recent->id, 'status' => Export::STATUS_READY, 'path' => 'exports/recent.zip']);
});

it('deletes abandoned temporary files and keeps those in use', function () {
    Storage::fake('public');
    $local = Storage::fake('local');
    $local->put('tmp/album-old.zip', 'zip');
    $local->put('tmp/drive/old.jpg', 'jpeg');
    $local->put('tmp/album-in-use.zip', 'zip');
    touch($local->path('tmp/album-old.zip'), now()->subHours(3)->getTimestamp());
    touch($local->path('tmp/drive/old.jpg'), now()->subHours(3)->getTimestamp());

    $this->artisan('photobooth:free-storage')->assertSuccessful();

    $local->assertMissing(['tmp/album-old.zip', 'tmp/drive/old.jpg']);
    $local->assertExists('tmp/album-in-use.zip');
});

it('queues failed moves again in Drive storage mode', function () {
    Storage::fake('public');
    Storage::fake('local');
    $failed = Capture::factory()->create(['drive_backup_status' => Capture::DRIVE_BACKUP_FAILED]);
    Queue::fake([BackupCaptureToGoogleDrive::class]);

    $this->artisan('photobooth:free-storage')->assertSuccessful();

    Queue::assertPushed(BackupCaptureToGoogleDrive::class, fn (BackupCaptureToGoogleDrive $job): bool => $job->capture->is($failed));
});

it('does not queue failed backups when storage is local', function () {
    config()->set('photobooth.storage', 'local');
    Storage::fake('public');
    Storage::fake('local');
    Capture::factory()->create(['drive_backup_status' => Capture::DRIVE_BACKUP_FAILED]);
    Queue::fake([BackupCaptureToGoogleDrive::class]);

    $this->artisan('photobooth:free-storage')->assertSuccessful();

    Queue::assertNotPushed(BackupCaptureToGoogleDrive::class);
});

it('finishes the cleanup when a move is retried after the photo reached Drive', function () {
    Storage::fake('public');
    $capture = Capture::factory()->storedInDrive()->create();
    Storage::disk('public')->put($capture->media_path, 'jpeg');

    (new BackupCaptureToGoogleDrive($capture))->handle(app(GoogleDriveBackup::class));

    Storage::disk('public')->assertMissing($capture->media_path);
});

it('does not leave thumbnails behind when the photo moved to Drive while they were made', function () {
    Storage::fake('public');
    $capture = Capture::factory()->storedInDrive()->create();
    Storage::disk('public')->put($capture->media_path, UploadedFile::fake()->image('p.jpg', 600, 900)->getContent());

    (new GenerateCaptureDerivatives($capture))->handle(app(ImageDerivatives::class));

    expect(Storage::disk('public')->allFiles())->toBe([]);
});
