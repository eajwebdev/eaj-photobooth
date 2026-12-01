<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\StoreDirectShotsRequest;
use App\Models\Capture;
use App\Services\CaptureRecorder;
use App\Services\DirectDriveUpload;
use Illuminate\Http\JsonResponse;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

class DirectShotsController extends Controller
{
    /**
     * Adds the raw shots a phone sent to Drive after its photo was saved.
     */
    public function store(StoreDirectShotsRequest $request, DirectDriveUpload $uploads, CaptureRecorder $recorder): JsonResponse
    {
        $capture = Capture::query()->where('client_uuid', $request->validated('client_uuid'))->firstOrFail();

        try {
            $files = $uploads->finish(
                $request->validated('ticket'),
                $request->validated('file_ids'),
                $capture->client_uuid,
                $capture->type,
                DirectDriveUpload::PURPOSE_SHOTS,
            );
        } catch (ValidationException $exception) {
            throw $exception;
        } catch (Throwable $exception) {
            report($exception);
            abort(Response::HTTP_SERVICE_UNAVAILABLE, 'Google Drive is not available right now.');
        }

        $recorder->addShotsFromDrive($capture, $files);

        return response()->json(['data' => ['shots' => $capture->shots()->count()]]);
    }
}
