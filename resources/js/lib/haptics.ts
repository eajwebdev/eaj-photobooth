const TAP_MS = 30;

/** A short tick the moment a photo is taken. Android only; iPhones have no vibration for web pages. */
export function tick(): void {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(TAP_MS);
    }
}
