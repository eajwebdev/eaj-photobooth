import type { Size } from '@/lib/capture-geometry';

/**
 * Virtual backdrops (party module, beta). Every scene is painted in code, so
 * there are no image files to download and they look sharp at any size.
 * "Soft blur" keeps the real room but blurs it, like a portrait lens.
 */
export type BackdropSlug = 'blur' | 'paris' | 'santorini' | 'sunset' | 'ballroom' | 'stars' | 'drapes';

export interface Backdrop {
    slug: BackdropSlug;
    label: string;
}

export const BACKDROPS: Backdrop[] = [
    { slug: 'blur', label: 'Soft blur' },
    { slug: 'paris', label: 'Paris at night' },
    { slug: 'santorini', label: 'Santorini' },
    { slug: 'sunset', label: 'Beach sunset' },
    { slug: 'ballroom', label: 'Grand ballroom' },
    { slug: 'stars', label: 'Starry night' },
    { slug: 'drapes', label: 'Royal drapes' },
];

/**
 * How much of a pixel is the guest, from the model's confidence (0–1).
 * Below 0.3 it is room, above 0.7 it is the guest, with a smooth edge between
 * so hair and shoulders blend instead of looking cut out.
 */
export function maskAlpha(confidence: number): number {
    const t = Math.min(1, Math.max(0, (confidence - 0.3) / 0.4));

    return Math.round(t * t * (3 - 2 * t) * 255);
}

/**
 * Blends this frame's confidences into the running mask, in place, so edges
 * do not flicker from frame to frame. `weight` is how much the new frame counts.
 */
export function smoothMask(running: Float32Array, next: Float32Array, weight = 0.6): void {
    const length = Math.min(running.length, next.length);

    for (let i = 0; i < length; i++) {
        running[i] = running[i] + (next[i] - running[i]) * weight;
    }
}

/** Above this many milliseconds of work per frame, the camera starts to feel laggy. */
export const FRAME_BUDGET_MS = 24;
/** On the lightest level, this slow means backdrops are not worth it on this phone. */
export const GIVE_UP_MS = 60;

/**
 * Decides, from the average work per frame, whether a phone keeps its current
 * backdrop quality, steps down to a lighter one, or turns backdrops off.
 */
export function pickQualityStep(averageWorkMs: number, level: number, levelCount: number): 'keep' | 'lighter' | 'off' {
    const isLightest = level >= levelCount - 1;

    if (!isLightest) {
        return averageWorkMs > FRAME_BUDGET_MS ? 'lighter' : 'keep';
    }

    return averageWorkMs > GIVE_UP_MS ? 'off' : 'keep';
}

/** A small seeded random generator, so a scene paints the same every time. */
export function seededRandom(seed: number): () => number {
    let state = seed >>> 0;

    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

type Paint = (ctx: CanvasRenderingContext2D, size: Size) => void;

function verticalGradient(ctx: CanvasRenderingContext2D, size: Size, stops: [number, string][], from = 0, to = size.h): void {
    const gradient = ctx.createLinearGradient(0, from, 0, to);
    stops.forEach(([offset, color]) => gradient.addColorStop(offset, color));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, from, size.w, to - from);
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string, alpha: number): void {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = alpha;
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    ctx.globalAlpha = 1;
}

function bokeh(ctx: CanvasRenderingContext2D, size: Size, count: number, colors: string[], area: { top: number; bottom: number }, seed: number): void {
    const random = seededRandom(seed);
    const unit = Math.min(size.w, size.h);

    for (let i = 0; i < count; i++) {
        const x = random() * size.w;
        const y = size.h * (area.top + random() * (area.bottom - area.top));
        const radius = unit * (0.015 + random() * 0.05);
        glow(ctx, x, y, radius, colors[i % colors.length], 0.25 + random() * 0.45);
    }
}

function stars(ctx: CanvasRenderingContext2D, size: Size, count: number, bottom: number, seed: number): void {
    const random = seededRandom(seed);
    const unit = Math.min(size.w, size.h);

    for (let i = 0; i < count; i++) {
        const x = random() * size.w;
        const y = random() * random() * size.h * bottom;
        const radius = unit * (0.0012 + random() * 0.0028);
        ctx.globalAlpha = 0.35 + random() * 0.65;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();

        if (random() > 0.93) {
            glow(ctx, x, y, radius * 9, 'rgba(220,230,255,0.9)', 0.35);
        }
    }

    ctx.globalAlpha = 1;
}

const paintParis: Paint = (ctx, size) => {
    const { w, h } = size;
    verticalGradient(ctx, size, [
        [0, '#070f2e'],
        [0.55, '#1b2a5c'],
        [1, '#4a2f4f'],
    ]);
    stars(ctx, size, 120, 0.5, 7);
    glow(ctx, w / 2, h * 1.05, w * 0.9, 'rgba(255,190,110,0.55)', 0.6);
    bokeh(ctx, size, 46, ['rgba(255,205,120,0.9)', 'rgba(255,170,90,0.9)', 'rgba(255,235,190,0.9)'], { top: 0.62, bottom: 1 }, 21);

    // The tower stands to the right so it peeks out beside the guests.
    const towerHeight = h * 0.86;
    const cx = w * 0.8;
    const base = h;
    ctx.save();
    ctx.shadowColor = 'rgba(255,200,110,0.9)';
    ctx.shadowBlur = Math.min(w, h) * 0.03;
    ctx.fillStyle = '#d7a548';
    ctx.beginPath();
    ctx.moveTo(cx - towerHeight * 0.2, base);
    ctx.quadraticCurveTo(cx - towerHeight * 0.07, base - towerHeight * 0.42, cx - towerHeight * 0.025, base - towerHeight * 0.86);
    ctx.lineTo(cx, base - towerHeight);
    ctx.lineTo(cx + towerHeight * 0.025, base - towerHeight * 0.86);
    ctx.quadraticCurveTo(cx + towerHeight * 0.07, base - towerHeight * 0.42, cx + towerHeight * 0.2, base);
    ctx.lineTo(cx + towerHeight * 0.1, base);
    ctx.quadraticCurveTo(cx, base - towerHeight * 0.2, cx - towerHeight * 0.1, base);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = 'rgba(40,24,10,0.55)';
    ctx.lineWidth = Math.max(1, towerHeight * 0.006);

    for (const level of [0.3, 0.56]) {
        const y = base - towerHeight * level;
        const half = towerHeight * (level < 0.4 ? 0.12 : 0.06);
        ctx.beginPath();
        ctx.moveTo(cx - half, y);
        ctx.lineTo(cx + half, y);
        ctx.stroke();
    }

    glow(ctx, cx, base - towerHeight, towerHeight * 0.05, 'rgba(255,240,200,1)', 0.9);
};

const paintSantorini: Paint = (ctx, size) => {
    const { w, h } = size;
    verticalGradient(ctx, size, [
        [0, '#6fb3e8'],
        [0.5, '#bfe1f7'],
        [0.56, '#eaf5fb'],
    ]);
    glow(ctx, w * 0.2, h * 0.18, w * 0.25, 'rgba(255,255,240,1)', 0.7);
    verticalGradient(
        ctx,
        size,
        [
            [0, '#2f7fc1'],
            [1, '#13467f'],
        ],
        h * 0.52,
        h,
    );

    const random = seededRandom(33);
    const unit = Math.min(w, h);

    // Whitewashed houses climbing the cliff on both sides, with blue domes.
    for (let i = 0; i < 28; i++) {
        const side = i % 2 === 0 ? 0 : 1;
        const edge = random() * 0.32;
        const x = side === 0 ? w * edge : w * (1 - edge);
        const bw = unit * (0.08 + random() * 0.1);
        const bh = unit * (0.06 + random() * 0.09);
        const y = h * (0.6 + random() * 0.38) - bh;
        ctx.fillStyle = random() > 0.15 ? '#fbfbf6' : '#f0d9b5';
        ctx.fillRect(x - bw / 2, y, bw, bh + h);
        ctx.fillStyle = 'rgba(90,120,150,0.25)';
        ctx.fillRect(x - bw / 2 + bw * 0.6, y, bw * 0.4, bh + h);
        ctx.fillStyle = '#25508f';
        ctx.fillRect(x - bw * 0.12, y + bh * 0.4, bw * 0.24, bh * 0.4);

        if (random() > 0.6) {
            ctx.fillStyle = '#1d5fb0';
            ctx.beginPath();
            ctx.arc(x, y, bw * 0.32, Math.PI, 0);
            ctx.fill();
            ctx.fillStyle = '#fbfbf6';
            ctx.fillRect(x - bw * 0.01, y - bw * 0.48, bw * 0.02, bw * 0.16);
        }
    }
};

function palm(ctx: CanvasRenderingContext2D, baseX: number, baseY: number, height: number, lean: number): void {
    const topX = baseX + lean * height;
    const topY = baseY - height;
    ctx.strokeStyle = '#1a0f1c';
    ctx.lineCap = 'round';
    ctx.lineWidth = height * 0.035;
    ctx.beginPath();
    ctx.moveTo(baseX, baseY);
    ctx.quadraticCurveTo(baseX + lean * height * 0.2, baseY - height * 0.6, topX, topY);
    ctx.stroke();

    ctx.lineWidth = height * 0.018;

    for (let i = 0; i < 7; i++) {
        const angle = -Math.PI + (i / 6) * Math.PI;
        const length = height * (0.32 + (i % 2) * 0.08);
        const endX = topX + Math.cos(angle) * length;
        const endY = topY + Math.sin(angle) * length * 0.35 + length * 0.35;
        ctx.beginPath();
        ctx.moveTo(topX, topY);
        ctx.quadraticCurveTo(topX + Math.cos(angle) * length * 0.5, topY - length * 0.25, endX, endY);
        ctx.stroke();
    }
}

const paintSunset: Paint = (ctx, size) => {
    const { w, h } = size;
    const horizon = h * 0.62;
    verticalGradient(
        ctx,
        size,
        [
            [0, '#2b1a4d'],
            [0.45, '#b8456a'],
            [0.8, '#f07b4b'],
            [1, '#ffc36b'],
        ],
        0,
        horizon,
    );
    glow(ctx, w / 2, horizon, w * 0.55, 'rgba(255,210,120,1)', 0.65);
    ctx.fillStyle = '#ffd987';
    ctx.beginPath();
    ctx.arc(w / 2, horizon, Math.min(w, h) * 0.11, Math.PI, 0);
    ctx.fill();

    verticalGradient(
        ctx,
        size,
        [
            [0, '#c0566a'],
            [0.4, '#5a2e5a'],
            [1, '#1d1430'],
        ],
        horizon,
        h,
    );

    const random = seededRandom(5);

    for (let i = 0; i < 26; i++) {
        const y = horizon + (h - horizon) * (random() * 0.8);
        const width = w * (0.04 + random() * 0.18) * (1 - (y - horizon) / (h - horizon) / 2);
        ctx.fillStyle = `rgba(255,214,140,${0.25 + random() * 0.35})`;
        ctx.fillRect(w / 2 - width / 2 + (random() - 0.5) * w * 0.12, y, width, Math.max(1, h * 0.004));
    }

    palm(ctx, w * 0.06, h, h * 0.7, 0.18);
    palm(ctx, w * 0.95, h, h * 0.62, -0.2);
};

const paintBallroom: Paint = (ctx, size) => {
    const { w, h } = size;
    verticalGradient(ctx, size, [
        [0, '#1c0c0a'],
        [0.55, '#43231a'],
        [1, '#2a140f'],
    ]);
    bokeh(ctx, size, 70, ['rgba(255,214,150,0.9)', 'rgba(255,190,110,0.9)', 'rgba(255,244,214,0.9)'], { top: 0.05, bottom: 0.75 }, 77);

    // A chandelier glowing at the top centre.
    const cx = w / 2;
    const cy = h * 0.12;
    const unit = Math.min(w, h);
    glow(ctx, cx, cy, unit * 0.35, 'rgba(255,220,150,1)', 0.7);
    ctx.fillStyle = 'rgba(255,240,205,0.95)';

    for (let ring = 0; ring < 3; ring++) {
        const radius = unit * (0.06 + ring * 0.05);
        const count = 8 + ring * 6;

        for (let i = 0; i < count; i++) {
            const angle = (i / count) * Math.PI * 2;
            ctx.beginPath();
            ctx.arc(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius * 0.35 + ring * unit * 0.03, unit * 0.006, 0, Math.PI * 2);
            ctx.fill();
        }
    }

    verticalGradient(
        ctx,
        size,
        [
            [0, 'rgba(120,70,40,0)'],
            [1, 'rgba(255,200,130,0.35)'],
        ],
        h * 0.78,
        h,
    );
};

const paintStars: Paint = (ctx, size) => {
    const { w, h } = size;
    verticalGradient(ctx, size, [
        [0, '#03081f'],
        [0.6, '#16124a'],
        [1, '#3a2a6e'],
    ]);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-0.5);
    ctx.scale(1, 0.25);
    glow(ctx, 0, 0, Math.max(w, h) * 0.6, 'rgba(160,150,255,0.8)', 0.35);
    ctx.restore();
    stars(ctx, size, 520, 1.1, 99);
    glow(ctx, w * 0.82, h * 0.16, Math.min(w, h) * 0.12, 'rgba(255,250,225,1)', 0.5);
    ctx.fillStyle = '#fff8e2';
    ctx.beginPath();
    ctx.arc(w * 0.82, h * 0.16, Math.min(w, h) * 0.04, 0, Math.PI * 2);
    ctx.fill();
};

const paintDrapes: Paint = (ctx, size) => {
    const { w, h } = size;
    ctx.fillStyle = '#0c2470';
    ctx.fillRect(0, 0, w, h);

    // Folds: each one dark at its edges and lit in the middle.
    const folds = 9;
    const foldWidth = w / folds;

    for (let i = 0; i < folds; i++) {
        const x = i * foldWidth;
        const gradient = ctx.createLinearGradient(x, 0, x + foldWidth, 0);
        gradient.addColorStop(0, '#071648');
        gradient.addColorStop(0.45, '#2a4fb8');
        gradient.addColorStop(0.6, '#1d3a96');
        gradient.addColorStop(1, '#071648');
        ctx.fillStyle = gradient;
        ctx.fillRect(x, 0, foldWidth + 1, h);
    }

    // A gold valance of swags across the top.
    const swags = 5;
    const swagWidth = w / swags;
    const depth = h * 0.09;
    ctx.fillStyle = '#0a1d5e';
    ctx.fillRect(0, 0, w, h * 0.04);

    for (let i = 0; i < swags; i++) {
        const x = i * swagWidth;
        ctx.fillStyle = '#132d85';
        ctx.beginPath();
        ctx.moveTo(x, h * 0.04);
        ctx.quadraticCurveTo(x + swagWidth / 2, h * 0.04 + depth * 2, x + swagWidth, h * 0.04);
        ctx.fill();
        ctx.strokeStyle = '#d4af5a';
        ctx.lineWidth = Math.max(2, h * 0.008);
        ctx.beginPath();
        ctx.moveTo(x, h * 0.04);
        ctx.quadraticCurveTo(x + swagWidth / 2, h * 0.04 + depth * 2, x + swagWidth, h * 0.04);
        ctx.stroke();
        ctx.fillStyle = '#e2c172';
        ctx.fillRect(x - h * 0.006, h * 0.04, h * 0.012, depth * 0.9);
        ctx.beginPath();
        ctx.arc(x, h * 0.04 + depth, h * 0.014, 0, Math.PI * 2);
        ctx.fill();
    }

    ctx.fillStyle = '#d4af5a';
    ctx.fillRect(0, h * 0.035, w, Math.max(2, h * 0.008));
    glow(ctx, w / 2, h * 0.55, Math.max(w, h) * 0.55, 'rgba(120,160,255,0.6)', 0.35);
};

const PAINTERS: Record<Exclude<BackdropSlug, 'blur'>, Paint> = {
    paris: paintParis,
    santorini: paintSantorini,
    sunset: paintSunset,
    ballroom: paintBallroom,
    stars: paintStars,
    drapes: paintDrapes,
};

/**
 * Paints a scene into a new canvas of `size`. `mirror` flips it, so a scene
 * shown behind the mirrored front camera reads the right way round.
 */
export function paintBackdrop(slug: Exclude<BackdropSlug, 'blur'>, size: Size, mirror = false): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = size.w;
    canvas.height = size.h;
    const ctx = canvas.getContext('2d');

    if (!ctx) {
        return canvas;
    }

    if (mirror) {
        ctx.translate(size.w, 0);
        ctx.scale(-1, 1);
    }

    PAINTERS[slug](ctx, size);

    return canvas;
}

const thumbnails = new Map<BackdropSlug, string>();

/** A small preview for the picker; "Soft blur" gets a soft navy-and-gold swatch. */
export function backdropThumbnail(slug: BackdropSlug): string {
    const cached = thumbnails.get(slug);

    if (cached) {
        return cached;
    }

    let canvas: HTMLCanvasElement;

    if (slug === 'blur') {
        canvas = document.createElement('canvas');
        canvas.width = 120;
        canvas.height = 120;
        const ctx = canvas.getContext('2d');

        if (ctx) {
            ctx.fillStyle = '#2b3d6e';
            ctx.fillRect(0, 0, 120, 120);
            glow(ctx, 35, 40, 60, 'rgba(255,214,150,1)', 0.7);
            glow(ctx, 90, 85, 55, 'rgba(160,190,255,1)', 0.6);
        }
    } else {
        canvas = paintBackdrop(slug, { w: 120, h: 120 });
    }

    const url = canvas.toDataURL('image/png');
    thumbnails.set(slug, url);

    return url;
}
