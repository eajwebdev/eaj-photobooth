import { maskAlpha, paintBackdrop, pickQualityStep, smoothMask, type BackdropSlug } from '@/lib/backdrops';
import { fitWithin, type Size } from '@/lib/capture-geometry';
import { loadSegmenter } from '@/lib/segmenter';
import { useEffect, useRef, useState, type RefObject } from 'react';

export type BackdropStatus = 'off' | 'loading' | 'ready' | 'slow' | 'error';

/**
 * From best to lightest. Every phone starts at the top; a phone that cannot
 * keep up steps down (smaller picture, the person found every other frame)
 * before backdrops are switched off altogether.
 */
const QUALITY_LEVELS = [
    { longSide: 1280, maskEvery: 1 },
    { longSide: 960, maskEvery: 2 },
    { longSide: 720, maskEvery: 2 },
] as const;

/** The model looks at a small copy of each frame: fast, and plenty for finding people. */
const MASK_LONG_SIDE = 256;
/** The first frames include warming up the engine, so they are not measured. */
const WARM_UP_FRAMES = 10;
/** How long each speed check looks at before deciding. */
const MEASURE_MS = 2000;
/** If the camera has not sent a new frame by then, draw anyway (it may have been swapped). */
const FRAME_WATCHDOG_MS = 250;

function canvas2d(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    return [canvas, canvas.getContext('2d', { willReadFrequently: false })!];
}

interface Buffers {
    video: Size;
    level: number;
    out: Size;
    small: [HTMLCanvasElement, CanvasRenderingContext2D];
    mask: [HTMLCanvasElement, CanvasRenderingContext2D];
    maskImage: ImageData;
    /** The mask at twice the size, softened, so edges blend instead of stepping. */
    soft: [HTMLCanvasElement, CanvasRenderingContext2D];
    hasMask: boolean;
    running: Float32Array | null;
    person: [HTMLCanvasElement, CanvasRenderingContext2D];
    /** Soft blur: the room drawn tiny, then scaled up twice. */
    tiny: [HTMLCanvasElement, CanvasRenderingContext2D];
    mid: [HTMLCanvasElement, CanvasRenderingContext2D];
    scene: HTMLCanvasElement | null;
}

function makeBuffers(video: Size, level: number, slug: BackdropSlug, mirror: boolean): Buffers {
    const out = fitWithin(video, QUALITY_LEVELS[level].longSide);
    const small = fitWithin(video, MASK_LONG_SIDE);
    const mask = canvas2d(small.w, small.h);

    return {
        video,
        level,
        out,
        small: canvas2d(small.w, small.h),
        mask,
        maskImage: mask[1].createImageData(small.w, small.h),
        soft: canvas2d(small.w * 2, small.h * 2),
        hasMask: false,
        running: null,
        person: canvas2d(out.w, out.h),
        tiny: canvas2d(Math.max(8, Math.round(out.w / 24)), Math.max(8, Math.round(out.h / 24))),
        mid: canvas2d(Math.max(16, Math.round(out.w / 6)), Math.max(16, Math.round(out.h / 6))),
        scene: slug === 'blur' ? null : paintBackdrop(slug, out, mirror),
    };
}

/**
 * Draws the camera with the guests in front of a virtual backdrop into
 * `canvasRef`. Everything runs on the guest's own phone, so the number of
 * guests at the party does not matter; what matters is each phone keeping up,
 * which is why the work follows the camera's own frames and steps down on
 * slower phones. The canvas is not mirrored (the screen mirrors it like the
 * video), so the scene is painted mirrored for the front camera.
 */
export function useBackdrop(videoRef: RefObject<HTMLVideoElement | null>, slug: BackdropSlug | null, mirror: boolean) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [status, setStatus] = useState<BackdropStatus>('off');

    useEffect(() => {
        if (!slug) {
            setStatus('off');

            return;
        }

        let stopped = false;
        let cancelFrame = () => {};
        let buffers: Buffers | null = null;
        let level = 0;
        let lastTimestamp = 0;
        let frameCount = 0;
        let measureStart = 0;
        let measuredFrames = 0;
        let measuredWorkMs = 0;

        setStatus('loading');

        /** Waits for the camera's next new frame, so 120 Hz screens do not redo the same picture. */
        const scheduleFrame = (callback: () => void) => {
            const video = videoRef.current;

            if (!video || typeof video.requestVideoFrameCallback !== 'function') {
                const handle = window.requestAnimationFrame(callback);
                cancelFrame = () => window.cancelAnimationFrame(handle);

                return;
            }

            let ran = false;
            const run = () => {
                if (!ran) {
                    ran = true;
                    cancel();
                    callback();
                }
            };
            const handle = video.requestVideoFrameCallback(run);
            const watchdog = window.setTimeout(run, FRAME_WATCHDOG_MS);
            const cancel = () => {
                video.cancelVideoFrameCallback(handle);
                window.clearTimeout(watchdog);
            };
            cancelFrame = () => {
                ran = true;
                cancel();
            };
        };

        loadSegmenter()
            .then((segmenter) => {
                if (stopped) {
                    return;
                }

                const step = () => {
                    if (stopped) {
                        return;
                    }

                    const video = videoRef.current;
                    const canvas = canvasRef.current;

                    if (!video || !canvas || video.readyState < 2 || !video.videoWidth) {
                        scheduleFrame(step);

                        return;
                    }

                    const started = performance.now();

                    if (!buffers || buffers.level !== level || buffers.video.w !== video.videoWidth || buffers.video.h !== video.videoHeight) {
                        buffers = makeBuffers({ w: video.videoWidth, h: video.videoHeight }, level, slug, mirror);
                    }

                    const b = buffers;
                    const { w, h } = b.out;

                    if (canvas.width !== w || canvas.height !== h) {
                        canvas.width = w;
                        canvas.height = h;
                    }

                    const ctx = canvas.getContext('2d');

                    if (!ctx) {
                        return;
                    }

                    frameCount += 1;

                    // 1. Find the people in a small copy of the frame (on lighter levels, every other frame).
                    if (!b.hasMask || frameCount % QUALITY_LEVELS[level].maskEvery === 0) {
                        const [small, smallCtx] = b.small;
                        smallCtx.drawImage(video, 0, 0, small.width, small.height);
                        const timestamp = Math.max(lastTimestamp + 1, Math.round(started));
                        lastTimestamp = timestamp;
                        const result = segmenter.segmentForVideo(small, timestamp);

                        try {
                            const masks = result.confidenceMasks ?? [];
                            const personMask = masks.length > 1 ? masks[masks.length - 1] : masks[0];

                            if (personMask) {
                                const confidences = personMask.getAsFloat32Array();

                                if (!b.running || b.running.length !== confidences.length) {
                                    b.running = Float32Array.from(confidences);
                                } else {
                                    smoothMask(b.running, confidences);
                                }

                                const pixels = b.maskImage.data;

                                for (let i = 0; i < b.running.length; i++) {
                                    pixels[i * 4 + 3] = maskAlpha(b.running[i]);
                                }

                                b.mask[1].putImageData(b.maskImage, 0, 0);

                                // Browsers without canvas blur (older Safari) still get the smooth upscale.
                                const [soft, softCtx] = b.soft;
                                softCtx.clearRect(0, 0, soft.width, soft.height);
                                softCtx.filter = 'blur(3px)';
                                softCtx.imageSmoothingQuality = 'high';
                                softCtx.drawImage(b.mask[0], 0, 0, soft.width, soft.height);
                                softCtx.filter = 'none';
                                b.hasMask = true;
                            }
                        } finally {
                            result.close();
                        }
                    }

                    // 2. The guests, cut out with the (scaled-up, so softly feathered) mask.
                    const [person, personCtx] = b.person;
                    personCtx.globalCompositeOperation = 'copy';
                    personCtx.drawImage(video, 0, 0, w, h);
                    personCtx.globalCompositeOperation = 'destination-in';
                    personCtx.imageSmoothingQuality = 'high';
                    personCtx.drawImage(b.soft[0], 0, 0, w, h);

                    // 3. The backdrop, then the guests on top.
                    if (b.scene) {
                        ctx.drawImage(b.scene, 0, 0);
                    } else {
                        const [tiny, tinyCtx] = b.tiny;
                        const [mid, midCtx] = b.mid;
                        tinyCtx.drawImage(video, 0, 0, tiny.width, tiny.height);
                        midCtx.imageSmoothingQuality = 'high';
                        midCtx.drawImage(tiny, 0, 0, mid.width, mid.height);
                        ctx.imageSmoothingQuality = 'high';
                        ctx.drawImage(mid, 0, 0, w, h);
                    }

                    ctx.drawImage(person, 0, 0);

                    // 4. Keeping up? Checked all the time, since phones slow down as they warm up.
                    const finished = performance.now();

                    if (frameCount === 1) {
                        setStatus('ready');
                    }

                    if (frameCount > WARM_UP_FRAMES) {
                        if (measureStart === 0) {
                            measureStart = finished;
                        }

                        measuredFrames += 1;
                        measuredWorkMs += finished - started;

                        if (finished - measureStart >= MEASURE_MS) {
                            const verdict = pickQualityStep(measuredWorkMs / measuredFrames, level, QUALITY_LEVELS.length);
                            measureStart = 0;
                            measuredFrames = 0;
                            measuredWorkMs = 0;

                            if (verdict === 'off') {
                                setStatus('slow');

                                return;
                            }

                            if (verdict === 'lighter') {
                                level += 1;
                            }
                        }
                    }

                    scheduleFrame(step);
                };

                scheduleFrame(step);
            })
            .catch(() => {
                if (!stopped) {
                    setStatus('error');
                }
            });

        return () => {
            stopped = true;
            cancelFrame();
        };
    }, [mirror, slug, videoRef]);

    return { canvasRef, status };
}
