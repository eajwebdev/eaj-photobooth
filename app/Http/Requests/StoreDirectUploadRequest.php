<?php

namespace App\Http\Requests;

use App\Enums\CaptureType;
use Illuminate\Contracts\Validation\ValidationRule;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;
use Illuminate\Validation\Validator;

class StoreDirectUploadRequest extends FormRequest
{
    /** Same limits as StoreCaptureRequest, in bytes. */
    private const MAX_BYTES = [
        'poster' => 4096 * 1024,
        'shots[]' => 6144 * 1024,
        'signature' => 1024 * 1024,
    ];

    private const MAX_COLLAGE_BYTES = 12288 * 1024;

    private const MAX_BOOMERANG_BYTES = 25600 * 1024;

    private const MAX_SHOTS = 6;

    public function authorize(): bool
    {
        return true;
    }

    /**
     * Raw shots for a capture this phone already saved, rather than a new capture.
     */
    public function isForShots(): bool
    {
        return $this->filled('capture_ticket');
    }

    public function captureType(): CaptureType
    {
        return CaptureType::from((string) $this->input('type'));
    }

    /**
     * @return list<array{field: string, mime: string, size: int}>
     */
    public function promisedFiles(): array
    {
        return array_map(fn (array $file): array => [
            'field' => (string) $file['field'],
            'mime' => (string) $file['mime'],
            'size' => (int) $file['size'],
        ], $this->validated('files'));
    }

    /**
     * @return array<string, ValidationRule|array<mixed>|string>
     */
    public function rules(): array
    {
        return [
            'client_uuid' => ['required', 'uuid'],
            'type' => ['required', Rule::enum(CaptureType::class)],
            'station' => ['nullable', 'string', 'max:40'],
            'capture_ticket' => ['nullable', 'string', 'max:10000'],
            'files' => ['required', 'array', 'list', 'max:9'],
            'files.*.field' => ['required', Rule::in(['media', 'poster', 'signature', 'shots[]'])],
            'files.*.mime' => ['required', 'string'],
            'files.*.size' => ['required', 'integer', 'min:1'],
        ];
    }

    /**
     * @return list<callable(Validator): void>
     */
    public function after(): array
    {
        return [
            function (Validator $validator): void {
                if ($validator->errors()->isNotEmpty()) {
                    return;
                }

                $isBoomerang = $this->captureType() === CaptureType::Boomerang;
                $counts = array_count_values(array_column($this->input('files'), 'field'));

                $complete = $this->isForShots()
                    ? array_keys($counts) === ['shots[]'] && $counts['shots[]'] <= self::MAX_SHOTS
                    : ($counts['media'] ?? 0) === 1
                        && ($counts['poster'] ?? 0) === ($isBoomerang ? 1 : 0)
                        && ($counts['signature'] ?? 0) <= 1
                        && ! isset($counts['shots[]']);

                if (! $complete) {
                    $validator->errors()->add('files', 'The photo files are incomplete.');

                    return;
                }

                foreach ($this->input('files') as $index => $file) {
                    if (! in_array($file['mime'], $this->allowedMimes($file['field'], $isBoomerang), true)) {
                        $validator->errors()->add("files.{$index}.mime", 'This kind of file cannot be saved.');
                    }

                    $limit = self::MAX_BYTES[$file['field']] ?? ($isBoomerang ? self::MAX_BOOMERANG_BYTES : self::MAX_COLLAGE_BYTES);

                    if ((int) $file['size'] > $limit) {
                        $validator->errors()->add("files.{$index}.size", 'This file is too large to save.');
                    }
                }
            },
        ];
    }

    /**
     * @return list<string>
     */
    private function allowedMimes(string $field, bool $isBoomerang): array
    {
        return match (true) {
            $field === 'signature' => ['image/png'],
            $field === 'media' && $isBoomerang => ['video/mp4', 'video/webm', 'image/gif'],
            default => ['image/jpeg'],
        };
    }
}
