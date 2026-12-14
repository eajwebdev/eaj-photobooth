import { getCameraSource, type CameraSource } from '@/lib/camera-source';
import { captureShot, shotFromDslr } from '@/lib/capture';
import { DslrError, openDslr, type DslrSession } from '@/lib/dslr';
import { useCallback, useEffect, useRef, useState } from 'react';

export type CameraFacing = 'user' | 'environment';

export type CameraStatus = 'idle' | 'starting' | 'ready' | 'error' | 'unsupported';

export type CameraErrorKind = 'permission' | 'in-use' | 'not-found' | 'insecure' | 'dslr' | 'unknown';

export interface CameraError {
    kind: CameraErrorKind;
    message: string;
}

export interface CameraState {
    status: CameraStatus;
    error: CameraError | null;
    stream: MediaStream | null;
    /** The side actually in use, as reported by the device (may differ from the request). */
    facing: CameraFacing;
    /** This device's own camera, or the DSLR chosen in the admin settings. */
    source: CameraSource;
    /** False when the device only has one camera: hide the switch button. */
    canSwitch: boolean;
    start: (facing?: CameraFacing) => Promise<void>;
    switchCamera: () => Promise<void>;
    /** One raw shot of exactly the guide's crop (`aspect` = slot width / height). */
    capture: (video: HTMLVideoElement, aspect: number) => Promise<Blob>;
    stop: () => void;
    /** The DSLR will not start: use this device's own camera until the page is reloaded. */
    startDeviceCamera: () => Promise<void>;
}

const FRONT_LABEL = /front|user|selfie|facetime/i;
const BACK_LABEL = /back|rear|environment|world/i;

const ERROR_COPY: Record<CameraErrorKind, string> = {
    permission: 'Camera access is blocked. Allow the camera for this site in your browser settings, then tap Try again.',
    'in-use': 'The camera is being used by another app. Close that app, then tap Try again.',
    'not-found': 'No camera was found on this device.',
    insecure: 'The camera only works over a secure https link. Ask staff to open the booth from its https address.',
    dslr: 'The DSLR is not ready. Tap Try again.',
    unknown: 'The camera could not start. Tap Try again.',
};

function toCameraError(error: unknown): CameraError {
    if (error instanceof DslrError) {
        return { kind: 'dslr', message: error.message };
    }

    const name = error instanceof DOMException || error instanceof Error ? error.name : '';
    const kind: CameraErrorKind =
        name === 'NotAllowedError' || name === 'SecurityError'
            ? 'permission'
            : name === 'NotReadableError' || name === 'AbortError'
              ? 'in-use'
              : name === 'NotFoundError' || name === 'OverconstrainedError'
                ? 'not-found'
                : 'unknown';

    return { kind, message: ERROR_COPY[kind] };
}

function stopStream(stream: MediaStream | null): void {
    stream?.getTracks().forEach((track) => track.stop());
}

function detectFacing(stream: MediaStream, requested: CameraFacing): CameraFacing | null {
    const track = stream.getVideoTracks()[0];

    if (!track) {
        return null;
    }

    const reported = track.getSettings().facingMode;

    if (reported === 'user' || reported === 'environment') {
        return reported;
    }

    if (FRONT_LABEL.test(track.label)) {
        return 'user';
    }

    if (BACK_LABEL.test(track.label)) {
        return 'environment';
    }

    // Laptops and webcams report nothing: treat the only camera as the one asked for.
    return requested === 'user' ? 'user' : null;
}

type ExposureCapabilities = MediaTrackCapabilities & {
    exposureCompensation?: { min: number; max: number; step: number };
    exposureMode?: string[];
};

/**
 * Reception lighting is low: where the camera allows it, keep exposure
 * automatic and lift it a little (about a third of the available range).
 */
async function boostLowLight(track: MediaStreamTrack | undefined): Promise<void> {
    if (!track || typeof track.getCapabilities !== 'function') {
        return;
    }

    const capabilities = track.getCapabilities() as ExposureCapabilities;
    const advanced: Record<string, unknown> = {};

    if (capabilities.exposureMode?.includes('continuous')) {
        advanced.exposureMode = 'continuous';
    }

    if (capabilities.exposureCompensation && capabilities.exposureCompensation.max > 0) {
        const { max, step } = capabilities.exposureCompensation;
        advanced.exposureCompensation = Math.round(max / 3 / (step || 1)) * (step || 1);
    }

    if (Object.keys(advanced).length === 0) {
        return;
    }

    try {
        await track.applyConstraints({ advanced: [advanced as MediaTrackConstraintSet] });
    } catch {
        // Not supported on this device: the preview simply stays as it is.
    }
}

async function videoInputs(): Promise<MediaDeviceInfo[]> {
    try {
        return (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'videoinput');
    } catch {
        return [];
    }
}

/** Tries the ideal constraints first, then progressively looser ones. */
async function openStream(facing: CameraFacing, deviceId?: string): Promise<MediaStream> {
    const size = { width: { ideal: 1920 }, height: { ideal: 1440 } };
    const attempts: MediaTrackConstraints[] = deviceId
        ? [{ deviceId: { exact: deviceId }, ...size }, { deviceId: { exact: deviceId } }]
        : [{ facingMode: { ideal: facing }, ...size }, { facingMode: { ideal: facing } }, {}];

    let lastError: unknown = null;

    for (const video of attempts) {
        try {
            return await navigator.mediaDevices.getUserMedia({ video: Object.keys(video).length ? video : true, audio: false });
        } catch (error) {
            lastError = error;

            // Permission problems will not change with looser constraints.
            if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
                break;
            }
        }
    }

    throw lastError;
}

/**
 * The booth camera: one live stream at a time (iOS cannot hold two), with
 * front/back selection that survives browsers ignoring facingMode, restart on
 * return from the background, and plain-language errors.
 */
export function useCamera(initialFacing: CameraFacing = 'user'): CameraState {
    const [status, setStatus] = useState<CameraStatus>('idle');
    const [error, setError] = useState<CameraError | null>(null);
    const [stream, setStream] = useState<MediaStream | null>(null);
    const [facing, setFacing] = useState<CameraFacing>(initialFacing);
    const [canSwitch, setCanSwitch] = useState(false);
    const [source, setSource] = useState<CameraSource>('device');

    const streamRef = useRef<MediaStream | null>(null);
    const requestId = useRef(0);
    const wantedFacing = useRef<CameraFacing>(initialFacing);
    const active = useRef(false);
    const dslr = useRef<DslrSession | null>(null);
    const skipDslr = useRef(false);

    const closeDslr = useCallback(() => {
        dslr.current?.stop();
        dslr.current = null;
    }, []);

    const stop = useCallback(() => {
        active.current = false;
        requestId.current += 1;
        closeDslr();
        stopStream(streamRef.current);
        streamRef.current = null;
        setStream(null);
        setStatus('idle');
    }, [closeDslr]);

    const startDslr = useCallback(async () => {
        const id = ++requestId.current;
        active.current = true;
        setSource('dslr');
        setStatus('starting');
        setError(null);
        closeDslr();
        stopStream(streamRef.current);
        streamRef.current = null;
        setStream(null);

        const fail = (caught: unknown) => {
            if (id !== requestId.current) {
                return;
            }

            dslr.current = null;
            streamRef.current = null;
            setStream(null);
            setStatus('error');
            setError(toCameraError(caught));
        };

        try {
            const session = await openDslr(fail);

            if (id !== requestId.current) {
                session.stop();

                return;
            }

            dslr.current = session;
            streamRef.current = session.stream;
            setStream(session.stream);
            // Guests face the DSLR, so its preview works like a mirror.
            setFacing('user');
            setCanSwitch(false);
            setStatus('ready');
        } catch (caught) {
            fail(caught);
        }
    }, [closeDslr]);

    const start = useCallback(
        async (requested: CameraFacing = wantedFacing.current) => {
            if (getCameraSource() === 'dslr' && !skipDslr.current) {
                return startDslr();
            }

            setSource('device');

            if (!window.isSecureContext) {
                setStatus('unsupported');
                setError({ kind: 'insecure', message: ERROR_COPY.insecure });

                return;
            }

            if (!navigator.mediaDevices?.getUserMedia) {
                setStatus('unsupported');
                setError({ kind: 'not-found', message: ERROR_COPY['not-found'] });

                return;
            }

            const id = ++requestId.current;
            active.current = true;
            wantedFacing.current = requested;
            setStatus('starting');
            setError(null);

            // Release the old camera first: iOS cannot open a second stream.
            stopStream(streamRef.current);
            streamRef.current = null;
            setStream(null);

            try {
                let next = await openStream(requested);
                let actual = detectFacing(next, requested);

                // Some browsers ignore facingMode: pick the other camera by its label, or any other device.
                if (actual !== null && actual !== requested) {
                    const devices = await videoInputs();
                    const currentId = next.getVideoTracks()[0]?.getSettings().deviceId;
                    const pattern = requested === 'user' ? FRONT_LABEL : BACK_LABEL;
                    const match = devices.find((device) => pattern.test(device.label)) ?? devices.find((device) => device.deviceId !== currentId);

                    if (match && match.deviceId !== currentId) {
                        stopStream(next);
                        next = await openStream(requested, match.deviceId);
                        actual = detectFacing(next, requested) ?? requested;
                    }
                }

                if (id !== requestId.current) {
                    stopStream(next);

                    return;
                }

                void boostLowLight(next.getVideoTracks()[0]);
                streamRef.current = next;
                setStream(next);
                setFacing(actual ?? requested);
                setStatus('ready');
                setCanSwitch((await videoInputs()).length > 1);
            } catch (caught) {
                if (id !== requestId.current) {
                    return;
                }

                setStatus('error');
                setError(toCameraError(caught));
            }
        },
        [startDslr],
    );

    const startDeviceCamera = useCallback(() => {
        skipDslr.current = true;
        closeDslr();

        return start();
    }, [closeDslr, start]);

    const switchCamera = useCallback(() => start(facing === 'user' ? 'environment' : 'user'), [facing, start]);

    const capture = useCallback(
        async (video: HTMLVideoElement, aspect: number) => {
            if (dslr.current) {
                const preview = { w: video.videoWidth, h: video.videoHeight };

                return shotFromDslr(await dslr.current.takePhoto(), preview, aspect);
            }

            return captureShot({
                video,
                track: streamRef.current?.getVideoTracks()[0] ?? null,
                aspect,
                mirror: facing === 'user',
            });
        },
        [facing],
    );

    // Phones may kill the camera while the app is in the background.
    useEffect(() => {
        const onVisibilityChange = () => {
            if (document.visibilityState !== 'visible' || !active.current) {
                return;
            }

            const track = streamRef.current?.getVideoTracks()[0];

            if (!track || track.readyState === 'ended') {
                void start(wantedFacing.current);
            }
        };

        document.addEventListener('visibilitychange', onVisibilityChange);

        return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    }, [start]);

    useEffect(
        () => () => {
            requestId.current += 1;
            closeDslr();
            stopStream(streamRef.current);
        },
        [closeDslr],
    );

    return { status, error, stream, facing, source, canSwitch, start, switchCamera, capture, stop, startDeviceCamera };
}
