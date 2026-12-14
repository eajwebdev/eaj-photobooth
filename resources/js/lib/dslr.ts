/** The DSLR bridge (public/dslr/dslr-bridge.ps1) running on the booth laptop. */
export const DSLR_BRIDGE_URL = 'http://127.0.0.1:5599';

const REQUEST_TIMEOUT_MS = 8000;
/** A little longer than the bridge itself waits for the photo. */
const CAPTURE_TIMEOUT_MS = 30_000;
/** Some cameras take a few seconds to raise the mirror and send the first picture. */
const FIRST_FRAME_TIMEOUT_MS = 12_000;
/** The live view stops for a moment after every photo, so a short gap is normal. */
const LOST_AFTER_MS = 10_000;
/** Still nothing by then: ask digiCamControl to open the live view again. */
const REOPEN_AFTER_MS = 3000;
const FRAME_GAP_MS = 33;
const RETRY_GAP_MS = 250;

export type DslrErrorKind =
    | 'no-bridge'
    | 'old-bridge'
    | 'not-accepted'
    | 'no-app'
    | 'no-commands'
    | 'no-camera'
    | 'no-live-view'
    | 'not-jpeg'
    | 'no-photo';

const ERROR_COPY: Record<DslrErrorKind, string> = {
    'no-bridge': 'The DSLR bridge is not running on this laptop, or it was started for another web address. Start it with the command in Settings.',
    'old-bridge': 'The DSLR bridge is an older version. Download it again, then restart it.',
    'not-accepted': 'The camera did not accept that value. Turn its mode dial to M (manual) and try again.',
    'no-app': 'digiCamControl is not answering. Open it and check that its web server is on.',
    'no-commands': 'digiCamControl is not accepting commands. Allow web server commands in its settings.',
    'no-camera': 'No DSLR was found. Check that it is switched on and connected by USB.',
    'no-live-view': 'The DSLR is connected but sends no live picture. Check that live view works in digiCamControl.',
    'not-jpeg': 'The DSLR is saving RAW files. Set its image quality to JPEG only.',
    'no-photo': 'The DSLR did not take the photo. Check its focus and battery, then try again.',
};

export class DslrError extends Error {
    constructor(public readonly kind: DslrErrorKind) {
        super(ERROR_COPY[kind]);
        this.name = 'DslrError';
    }
}

export function toDslrErrorKind(value: unknown, fallback: DslrErrorKind): DslrErrorKind {
    return typeof value === 'string' && value in ERROR_COPY ? (value as DslrErrorKind) : fallback;
}

/** The command staff run on the booth laptop, for this booth's own address. */
export function bridgeCommand(origin: string): string {
    return `powershell -ExecutionPolicy Bypass -File "$HOME\\Downloads\\dslr-bridge.ps1" -Site ${origin}`;
}

async function bridge(path: string, method: 'GET' | 'POST', fallback: DslrErrorKind, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
    let response: Response;

    try {
        response = await fetch(`${DSLR_BRIDGE_URL}${path}`, { method, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    } catch {
        // A bridge started for another address also ends up here: the browser hides its answer.
        throw new DslrError('no-bridge');
    }

    if (response.status === 404) {
        throw new DslrError('old-bridge');
    }

    if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: unknown } | null;

        throw new DslrError(toDslrErrorKind(body?.error, fallback));
    }

    return response;
}

/** The connected camera. `id` changes when staff swap to another one; `name` may be empty. */
export interface DslrCamera {
    id: string;
    name: string;
}

/** Resolves when the whole chain (bridge, digiCamControl, camera) is ready; otherwise rejects with what is missing. */
export async function checkDslr(): Promise<DslrCamera> {
    const status = (await (await bridge('/status', 'GET', 'no-app')).json()) as { ready: boolean; error: unknown; camera?: DslrCamera };

    if (!status.ready) {
        throw new DslrError(toDslrErrorKind(status.error, 'no-camera'));
    }

    if (!status.camera) {
        throw new DslrError('old-bridge');
    }

    return status.camera;
}

export interface DslrSetting {
    /** digiCamControl's name for it, e.g. "iso". */
    name: string;
    value: string;
    /** What this camera offers right now; it depends on the model, the lens and the mode dial. */
    options: string[];
}

/** Reading every setting takes a few requests to the camera program. */
const SETTINGS_TIMEOUT_MS = 20_000;

async function settingsFrom(response: Response): Promise<DslrSetting[]> {
    return ((await response.json()) as { settings: DslrSetting[] }).settings;
}

export async function fetchDslrSettings(): Promise<DslrSetting[]> {
    return settingsFrom(await bridge('/settings', 'GET', 'no-app', SETTINGS_TIMEOUT_MS));
}

/** Changes one setting on the camera itself and returns every setting as it is afterwards. */
export async function changeDslrSetting(name: string, value: string): Promise<DslrSetting[]> {
    const query = `name=${encodeURIComponent(name)}&value=${encodeURIComponent(value)}`;

    return settingsFrom(await bridge(`/settings?${query}`, 'POST', 'not-accepted', SETTINGS_TIMEOUT_MS));
}

/**
 * digiCamControl keeps handing out its last picture after the live view stops.
 * A working sensor never sends exactly the same bytes twice, so that is a frozen view.
 */
export function isSameFrame(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export interface DslrSession {
    /** The live view as a normal camera stream, so every screen shows it like a webcam. */
    stream: MediaStream;
    /** Fires the real shutter (and flash) and returns the photo the camera saved. */
    takePhoto: () => Promise<Blob>;
    stop: () => void;
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Starts the DSLR's live view. `onLost` runs once if the picture stops coming later on. */
export async function openDslr(onLost: (error: DslrError) => void): Promise<DslrSession> {
    await checkDslr();
    await bridge('/live/start', 'POST', 'no-live-view');

    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    let stopped = false;
    let capturing = false;
    let lastFrameAt = performance.now();
    let reopened = false;
    let lastBytes = new Uint8Array();

    const drawFrame = async () => {
        const bytes = new Uint8Array(await (await bridge('/live.jpg', 'GET', 'no-live-view')).arrayBuffer());

        if (isSameFrame(bytes, lastBytes)) {
            return;
        }

        lastBytes = bytes;
        const frame = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));

        if (canvas.width !== frame.width || canvas.height !== frame.height) {
            canvas.width = frame.width;
            canvas.height = frame.height;
        }

        context.drawImage(frame, 0, 0);
        frame.close();
        lastFrameAt = performance.now();
        reopened = false;
    };

    const stop = () => {
        if (stopped) {
            return;
        }

        stopped = true;
        stream?.getTracks().forEach((track) => track.stop());
        // Lets the sensor cool down between groups; also sent when the page is closing.
        void fetch(`${DSLR_BRIDGE_URL}/live/stop`, { method: 'POST', keepalive: true }).catch(() => undefined);
    };

    let stream: MediaStream | null = null;
    const deadline = performance.now() + FIRST_FRAME_TIMEOUT_MS;

    for (;;) {
        try {
            await drawFrame();
            break;
        } catch (error) {
            if (performance.now() > deadline) {
                stop();

                throw error instanceof DslrError ? error : new DslrError('no-live-view');
            }

            await sleep(RETRY_GAP_MS);
        }
    }

    stream = canvas.captureStream();

    void (async () => {
        while (!stopped) {
            // The bridge does one thing at a time: no live frames while it waits for a photo.
            if (capturing) {
                lastFrameAt = performance.now();
                await sleep(FRAME_GAP_MS);
                continue;
            }

            let problem: unknown = null;

            try {
                await drawFrame();
            } catch (error) {
                problem = error;
            }

            const silentFor = performance.now() - lastFrameAt;

            if (!stopped && !capturing && silentFor > LOST_AFTER_MS) {
                stop();
                onLost(problem instanceof DslrError ? problem : new DslrError('no-live-view'));

                return;
            }

            if (!stopped && !capturing && !reopened && silentFor > REOPEN_AFTER_MS) {
                reopened = true;
                await bridge('/live/start', 'POST', 'no-live-view').catch(() => undefined);
            }

            await sleep(problem ? RETRY_GAP_MS : FRAME_GAP_MS);
        }
    })();

    return {
        stream,
        stop,
        takePhoto: async () => {
            capturing = true;

            try {
                return await (await bridge('/capture', 'POST', 'no-photo', CAPTURE_TIMEOUT_MS)).blob();
            } finally {
                lastFrameAt = performance.now();
                capturing = false;
            }
        },
    };
}
