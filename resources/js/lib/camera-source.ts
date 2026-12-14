/** Where this device's booth photos come from: its own camera or webcam, or a DSLR connected by USB. */
export type CameraSource = 'device' | 'dslr';

const SOURCE_KEY = 'je.cameraSource';

/**
 * Kept on this device, not with the event settings: only the booth laptop has
 * the DSLR, and guests' phones must keep using their own cameras.
 */
export function getCameraSource(): CameraSource {
    try {
        return window.localStorage.getItem(SOURCE_KEY) === 'dslr' ? 'dslr' : 'device';
    } catch {
        return 'device';
    }
}

/** Returns false when the browser could not remember the choice (private mode). */
export function setCameraSource(source: CameraSource): boolean {
    try {
        window.localStorage.setItem(SOURCE_KEY, source);

        return true;
    } catch {
        return false;
    }
}
