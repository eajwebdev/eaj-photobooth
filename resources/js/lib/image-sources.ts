/** How long to wait before each new try at an image that would not load. */
const RETRY_DELAYS_MS = [1500, 4000, 10_000, 30_000, 30_000, 30_000];

/** Google's other image address for the same photo, for when the first is busy. Null for photos on this server. */
export function alternateSource(src: string): string | null {
    const match = src.match(/^https:\/\/lh3\.googleusercontent\.com\/d\/([^=/?]+)=(?:w(\d+)|s0)$/);

    return match ? `https://drive.google.com/thumbnail?id=${match[1]}&sz=w${match[2] ?? '2000'}` : null;
}

/**
 * Where to load an image from on each try: the normal address twice, Google's
 * other address, then `lastResort` (this server) if there is one.
 */
export function sourceForAttempt(src: string, attempt: number, lastResort?: string): string {
    if (attempt === 2) {
        return alternateSource(src) ?? src;
    }

    return attempt >= 3 && lastResort ? lastResort : src;
}

/** Milliseconds until the next try, or null to give up. */
export function retryDelay(attempt: number): number | null {
    return RETRY_DELAYS_MS[attempt] ?? null;
}
