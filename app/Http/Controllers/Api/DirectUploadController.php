<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\StoreDirectUploadRequest;
use App\Models\Capture;
use App\Services\DirectDriveUpload;
use App\Services\GoogleDriveBackup;
use Illuminate\Http\JsonResponse;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

class DirectUploadController extends Controller
{
    /**
     * Upload links for sending a capture straight to Drive, or mode "server"
     * when the phone should post the files here instead. With a capture ticket,
     * links for that saved capture's raw shots.
     */
    public function store(StoreDirectUploadRequest $request, GoogleDriveBackup $drive, DirectDriveUpload $uploads): JsonResponse
    {
        $saved = Capture::query()->where('client_uuid', $request->validated('client_uuid'))->first();

        if ($request->isForShots()) {
            abort_unless(
                $saved !== null && $uploads->ownsCapture($request->validated('capture_ticket'), $saved->client_uuid, $saved->type),
                Response::HTTP_NOT_FOUND,
            );
            abort_if($saved->shots()->exists(), Response::HTTP_CONFLICT, 'These raw photos are already saved.');
            abort_unless($drive->acceptsDirectUploads(), Response::HTTP_SERVICE_UNAVAILABLE, 'Direct uploads are switched off.');
        } elseif ($saved !== null || ! $drive->acceptsDirectUploads()) {
            return response()->json(['data' => ['mode' => 'server']]);
        }

        try {
            $opened = $uploads->open(
                $request->validated('client_uuid'),
                $request->captureType(),
                $request->promisedFiles(),
                $request->header('Origin') ?? $request->getSchemeAndHttpHost(),
                $request->isForShots() ? DirectDriveUpload::PURPOSE_SHOTS : DirectDriveUpload::PURPOSE_CAPTURE,
            );
        } catch (Throwable $exception) {
            report($exception);
            abort(Response::HTTP_SERVICE_UNAVAILABLE, 'Google Drive is not available right now.');
        }

        return response()->json(['data' => ['mode' => 'drive', ...$opened]], Response::HTTP_CREATED);
    }
}
