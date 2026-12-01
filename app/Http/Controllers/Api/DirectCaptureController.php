<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\StoreDirectCaptureRequest;
use App\Http\Resources\CaptureResource;
use App\Models\Capture;
use App\Services\CaptureRecorder;
use App\Services\DirectDriveUpload;
use App\Services\GoogleDriveBackup;
use Illuminate\Http\JsonResponse;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

class DirectCaptureController extends Controller
{
    /**
     * Saves a capture the phone already sent to Drive. Idempotent on
     * client_uuid: a retry returns the stored capture (200).
     */
    public function store(
        StoreDirectCaptureRequest $request,
        GoogleDriveBackup $drive,
        DirectDriveUpload $uploads,
        CaptureRecorder $recorder,
    ): JsonResponse {
        $existing = $request->existingCapture();

        if ($existing !== null) {
            return $this->present(['capture' => $existing, 'created' => false]);
        }

        abort_unless($drive->acceptsDirectUploads(), Response::HTTP_CONFLICT, 'Direct uploads are switched off.');

        try {
            $upload = $uploads->finish(
                $request->validated('ticket'),
                $request->validated('file_ids'),
                $request->validated('client_uuid'),
                $request->captureType(),
            );
        } catch (ValidationException $exception) {
            throw $exception;
        } catch (Throwable $exception) {
            report($exception);
            abort(Response::HTTP_SERVICE_UNAVAILABLE, 'Google Drive is not available right now.');
        }

        return $this->present($recorder->recordFromDrive($request, $upload));
    }

    /**
     * @param  array{capture: Capture, created: bool}  $result
     */
    private function present(array $result): JsonResponse
    {
        return CaptureResource::make($result['capture']->load(['album:id,code', 'layout:id,slug']))
            ->response()
            ->setStatusCode($result['created'] ? Response::HTTP_CREATED : Response::HTTP_OK);
    }
}
