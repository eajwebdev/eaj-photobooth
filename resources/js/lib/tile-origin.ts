const FRESH_MS = 1000;

export type TileOrigin = {
    x: number;
    y: number;
    scale: number;
    opacity: number;
};

let origin: (TileOrigin & { at: number }) | null = null;

/** Remembers where the tapped photo is, so the viewer can grow out of it. */
export function rememberTile(element: Element): void {
    const rect = element.getBoundingClientRect();

    origin = {
        x: rect.left + rect.width / 2 - window.innerWidth / 2,
        y: rect.top + rect.height / 2 - window.innerHeight / 2,
        scale: Math.max(0.1, rect.width / window.innerWidth),
        opacity: 0.4,
        at: Date.now(),
    };
}

/** The tapped photo's place, if it was tapped just now (not when arriving by link or the forward button). */
export function tileOrigin(): TileOrigin | null {
    if (!origin || Date.now() - origin.at > FRESH_MS) {
        return null;
    }

    const { x, y, scale, opacity } = origin;

    return { x, y, scale, opacity };
}
