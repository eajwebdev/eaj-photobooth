<?php

namespace App\Http\Requests;

use Illuminate\Contracts\Validation\ValidationRule;
use Illuminate\Foundation\Http\FormRequest;

class StoreDirectShotsRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * @return array<string, ValidationRule|array<mixed>|string>
     */
    public function rules(): array
    {
        return [
            'client_uuid' => ['required', 'uuid'],
            'ticket' => ['required', 'string', 'max:10000'],
            'file_ids' => ['required', 'array', 'list', 'max:6'],
            'file_ids.*' => ['required', 'string', 'distinct:strict', 'regex:/^[A-Za-z0-9_-]{5,128}$/'],
        ];
    }
}
