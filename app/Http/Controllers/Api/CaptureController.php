<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\StoreCaptureRequest;
use App\Http\Resources\CaptureResource;
use App\Models\Capture;
use App\Services\CaptureRecorder;
use App\Services\GoogleDriveBackup;
use Illuminate\Http\JsonResponse;
use Symfony\Component\HttpFoundation\Response;

class CaptureController extends Controller
{
    /**
     * Idempotent on client_uuid: a retried upload returns the stored capture (200).
     */
    public function store(StoreCaptureRequest $request, CaptureRecorder $recorder, GoogleDriveBackup $drive): JsonResponse
    {
        $existing = $request->existingCapture();

        // The phone keeps its copy and tries again later.
        abort_if(
            $existing === null && $drive->acceptsDirectUploads() && $this->fallbackIsFull(),
            Response::HTTP_SERVICE_UNAVAILABLE,
            'The server is waiting for Google Drive. The photo stays on this device and is sent later.',
        );

        ['capture' => $capture, 'created' => $created] = $existing !== null
            ? ['capture' => $existing, 'created' => false]
            : $recorder->record($request);

        return CaptureResource::make($capture->load(['album:id,code', 'layout:id,slug']))
            ->response()
            ->setStatusCode($created ? Response::HTTP_CREATED : Response::HTTP_OK);
    }

    private function fallbackIsFull(): bool
    {
        $waitingBytes = (int) Capture::query()->whereNull('stored_in_drive_at')->sum('size_bytes');

        return $waitingBytes >= (int) config('photobooth.fallback_max_mb') * 1024 * 1024;
    }

    public function show(Capture $capture): CaptureResource
    {
        abort_if($capture->is_hidden, Response::HTTP_NOT_FOUND);

        return CaptureResource::make($capture->load(['album:id,code', 'layout:id,slug']));
    }
}
