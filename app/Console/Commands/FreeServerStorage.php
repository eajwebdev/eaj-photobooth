<?php

namespace App\Console\Commands;

use App\Jobs\BackupCaptureToGoogleDrive;
use App\Models\Capture;
use App\Models\Export;
use App\Services\GoogleDriveBackup;
use Illuminate\Console\Command;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Facades\Storage;

class FreeServerStorage extends Command
{
    /**
     * Longer than any export takes to build, so files in use are never touched.
     */
    private const TEMPORARY_HOURS = 2;

    private const EXPORT_HOURS = 24;

    /**
     * The name and signature of the console command.
     *
     * @var string
     */
    protected $signature = 'photobooth:free-storage';

    /**
     * The console command description.
     *
     * @var string
     */
    protected $description = 'Delete server copies of photos that live in Google Drive, old exports and temporary files, and retry failed moves';

    /**
     * Execute the console command.
     */
    public function handle(GoogleDriveBackup $drive): int
    {
        $this->info("Deleted {$this->deleteMovedPhotos()} leftover photo file(s).");
        $this->info("Deleted {$this->deleteOldExports()} old export(s).");
        $this->info("Deleted {$this->deleteTemporaryFiles()} temporary file(s).");

        if ($drive->storesPhotos()) {
            $this->info("Queued {$this->retryFailedMoves()} failed move(s) again.");
        }

        return self::SUCCESS;
    }

    private function deleteMovedPhotos(): int
    {
        $deleted = 0;

        Capture::query()
            ->whereNotNull('stored_in_drive_at')
            ->with('shots')
            ->chunkById(100, function (Collection $captures) use (&$deleted): void {
                foreach ($captures as $capture) {
                    $deleted += $capture->deleteServerCopies();
                }
            });

        return $deleted;
    }

    /**
     * Exports hold a second copy of every photo and can be built again any time.
     */
    private function deleteOldExports(): int
    {
        $expired = now()->subHours(self::EXPORT_HOURS);

        Export::query()
            ->whereNotNull('path')
            ->where('updated_at', '<', $expired)
            ->update([
                'status' => Export::STATUS_FAILED,
                'path' => null,
                'error' => 'This download expired. Please prepare it again.',
            ]);

        // By file age, so the partial archive of a failed build goes too.
        return $this->deleteFilesOlderThan('exports', $expired->getTimestamp());
    }

    private function deleteTemporaryFiles(): int
    {
        return $this->deleteFilesOlderThan('tmp', now()->subHours(self::TEMPORARY_HOURS)->getTimestamp());
    }

    private function deleteFilesOlderThan(string $folder, int $timestamp): int
    {
        $disk = Storage::disk('local');
        $deleted = 0;

        foreach ($disk->allFiles($folder) as $path) {
            if ($disk->lastModified($path) < $timestamp && $disk->delete($path)) {
                $deleted++;
            }
        }

        return $deleted;
    }

    private function retryFailedMoves(): int
    {
        $queued = 0;

        Capture::query()
            ->whereNull('stored_in_drive_at')
            ->where('drive_backup_status', Capture::DRIVE_BACKUP_FAILED)
            ->chunkById(100, function (Collection $captures) use (&$queued): void {
                foreach ($captures as $capture) {
                    BackupCaptureToGoogleDrive::queueFor($capture);
                    $queued++;
                }
            });

        return $queued;
    }
}
