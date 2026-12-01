<?php

namespace App\Http\Requests;

use Illuminate\Contracts\Validation\ValidationRule;
use Illuminate\Support\Arr;

/**
 * The same details as StoreCaptureRequest, with Drive file IDs instead of files.
 */
class StoreDirectCaptureRequest extends StoreCaptureRequest
{
    /**
     * @return array<string, ValidationRule|array<mixed>|string>
     */
    public function rules(): array
    {
        return [
            ...Arr::except(parent::rules(), ['media', 'poster', 'signature', 'shots', 'shots.*']),
            'dominant_color' => ['nullable', 'string', 'regex:/^#[0-9a-f]{6}$/'],
            'ticket' => ['required', 'string', 'max:10000'],
            'file_ids' => ['required', 'array', 'list', 'max:9'],
            'file_ids.*' => ['required', 'string', 'distinct:strict', 'regex:/^[A-Za-z0-9_-]{5,128}$/'],
        ];
    }
}
