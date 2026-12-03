import type { ImageSegmenter } from '@mediapipe/tasks-vision';

/**
 * Loads Google's MediaPipe selfie segmenter, which finds the people in each
 * camera frame on the phone itself (nothing is uploaded). The engine and the
 * model are served from this site and only downloaded the first time a guest
 * picks a backdrop, so normal photos never pay for them.
 */
let loading: Promise<ImageSegmenter> | null = null;

async function create(delegate: 'GPU' | 'CPU'): Promise<ImageSegmenter> {
    const [{ ImageSegmenter }, loader, binary, model] = await Promise.all([
        import('@mediapipe/tasks-vision'),
        import('@mediapipe/tasks-vision/vision_wasm_internal.js?url'),
        import('@mediapipe/tasks-vision/vision_wasm_internal.wasm?url'),
        import('../../models/selfie_segmenter.tflite?url'),
    ]);

    return ImageSegmenter.createFromOptions(
        { wasmLoaderPath: loader.default, wasmBinaryPath: binary.default },
        {
            baseOptions: { modelAssetPath: model.default, delegate },
            runningMode: 'VIDEO',
            outputCategoryMask: false,
            outputConfidenceMasks: true,
        },
    );
}

export function loadSegmenter(): Promise<ImageSegmenter> {
    // The GPU is much faster; phones without WebGL support fall back to the CPU.
    loading ??= create('GPU').catch(() => create('CPU'));
    loading.catch(() => {
        loading = null;
    });

    return loading;
}
