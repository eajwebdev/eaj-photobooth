import type { Size } from '@/lib/capture-geometry';

/**
 * Virtual backdrops (party module, beta). Every scene is painted in code, so
 * there are no image files to download and they look sharp at any size.
 * "Soft blur" keeps the real room but blurs it, like a portrait lens.
 */
export type BackdropSlug = 'blur' | 'garden' | 'chapel' | 'lights' | 'ballroom' | 'drapes' | 'sakura' | 'paris' | 'santorini' | 'sunset';

export interface Backdrop {
    slug: BackdropSlug;
    label: string;
}

/** Wedding scenes first, then the honeymoon places. */
export const BACKDROPS: Backdrop[] = [
    { slug: 'blur', label: 'Soft blur' },
    { slug: 'garden', label: 'Flower arch' },
    { slug: 'chapel', label: 'Chapel aisle' },
    { slug: 'lights', label: 'Fairy lights' },
    { slug: 'ballroom', label: 'Grand ballroom' },
    { slug: 'drapes', label: 'Royal drapes' },
    { slug: 'sakura', label: 'Cherry blossoms' },
    { slug: 'paris', label: 'Paris at night' },
    { slug: 'santorini', label: 'Santorini' },
    { slug: 'sunset', label: 'Boracay sunset' },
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
    // Fade to the same colour, not to transparent black, or the edges turn grey.
    gradient.addColorStop(1, color.replace(/^rgba?\(([^,]+),([^,]+),([^,)]+)(?:,[^)]*)?\)$/, 'rgba($1,$2,$3,0)'));
    ctx.globalAlpha = alpha;
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    ctx.globalAlpha = 1;
}

function bokeh(
    ctx: CanvasRenderingContext2D,
    size: Size,
    count: number,
    colors: string[],
    area: { top: number; bottom: number },
    seed: number,
): void {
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

    // White sand along the bottom, with the last of the surf on it.
    const shore = h * 0.88;
    ctx.fillStyle = '#f3dcc0';
    ctx.beginPath();
    ctx.moveTo(0, shore + h * 0.02);
    ctx.quadraticCurveTo(w * 0.5, shore - h * 0.03, w, shore + h * 0.01);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();
    verticalGradient(
        ctx,
        size,
        [
            [0, 'rgba(255,190,140,0.35)'],
            [1, 'rgba(120,70,90,0.35)'],
        ],
        shore,
        h,
    );
    ctx.strokeStyle = 'rgba(255,250,240,0.8)';
    ctx.lineWidth = Math.max(1, h * 0.005);
    ctx.beginPath();
    ctx.moveTo(0, shore + h * 0.02);
    ctx.quadraticCurveTo(w * 0.5, shore - h * 0.03, w, shore + h * 0.01);
    ctx.stroke();

    palm(ctx, w * 0.06, h, h * 0.7, 0.18);
    palm(ctx, w * 0.95, h, h * 0.62, -0.2);
};

/** Blooms as [highlight, petal, shadow]: ivory, blush, champagne and white. */
const BLOOMS: [string, string, string][] = [
    ['#fffaf4', '#f3e4d6', '#c9ab94'],
    ['#ffeef1', '#f2b9c6', '#bf7488'],
    ['#fff4e4', '#efd0a2', '#c4925a'],
    ['#ffffff', '#f1efea', '#c8c4ba'],
    ['#ffe3ea', '#e98fa6', '#a94d67'],
];

function flower(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, colors: [string, string, string]): void {
    const [highlight, petal, shadow] = colors;
    const gradient = ctx.createRadialGradient(x - radius * 0.3, y - radius * 0.3, radius * 0.1, x, y, radius);
    gradient.addColorStop(0, highlight);
    gradient.addColorStop(0.6, petal);
    gradient.addColorStop(1, shadow);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    // A couple of curled petal edges, so it reads as a rose rather than a ball.
    ctx.strokeStyle = shadow;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = Math.max(1, radius * 0.09);
    ctx.beginPath();
    ctx.arc(x, y, radius * 0.55, 0.4, Math.PI * 1.3);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + radius * 0.08, y + radius * 0.05, radius * 0.28, Math.PI, Math.PI * 2.4);
    ctx.stroke();
    ctx.globalAlpha = 1;
}

function leaf(ctx: CanvasRenderingContext2D, x: number, y: number, length: number, angle: number, color: string): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(length / 2, 0, length / 2, length * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}

/** Greenery first, then roses on top, gathered around the given points. */
function floralCluster(ctx: CanvasRenderingContext2D, points: { x: number; y: number }[], unit: number, random: () => number): void {
    const greens = ['#4f6e43', '#6f8f58', '#89a86f', '#3c5a37'];

    for (const point of points) {
        for (let i = 0; i < 3; i++) {
            leaf(ctx, point.x, point.y, unit * (0.04 + random() * 0.05), random() * Math.PI * 2, greens[Math.floor(random() * greens.length)]);
        }
    }

    for (const point of points) {
        const radius = unit * (0.014 + random() * 0.022);
        flower(
            ctx,
            point.x + (random() - 0.5) * unit * 0.03,
            point.y + (random() - 0.5) * unit * 0.03,
            radius,
            BLOOMS[Math.floor(random() * BLOOMS.length)],
        );
    }
}

function petals(
    ctx: CanvasRenderingContext2D,
    size: Size,
    count: number,
    colors: string[],
    area: { top: number; bottom: number },
    seed: number,
): void {
    const random = seededRandom(seed);
    const unit = Math.min(size.w, size.h);

    for (let i = 0; i < count; i++) {
        ctx.save();
        ctx.translate(random() * size.w, size.h * (area.top + random() * (area.bottom - area.top)));
        ctx.rotate(random() * Math.PI);
        ctx.globalAlpha = 0.55 + random() * 0.4;
        ctx.fillStyle = colors[i % colors.length];
        ctx.beginPath();
        ctx.ellipse(0, 0, unit * (0.006 + random() * 0.007), unit * (0.003 + random() * 0.004), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    ctx.globalAlpha = 1;
}

/** An outdoor ceremony: a white arch dressed in roses on a summer lawn. */
const paintGarden: Paint = (ctx, size) => {
    const { w, h } = size;
    const unit = Math.min(w, h);
    const horizon = h * 0.6;
    verticalGradient(
        ctx,
        size,
        [
            [0, '#b9d8ee'],
            [0.7, '#e9eef0'],
            [1, '#f7efe0'],
        ],
        0,
        horizon,
    );
    glow(ctx, w * 0.15, h * 0.08, Math.max(w, h) * 0.45, 'rgba(255,248,225,1)', 0.75);

    // Trees in the distance, soft and slightly blue with haze.
    const random = seededRandom(12);
    const treeColors = ['#86a684', '#97b493', '#7b9a7a', '#a9c2a0'];

    for (let i = 0; i < 60; i++) {
        const x = random() * w;
        const radius = unit * (0.05 + random() * 0.09);
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = treeColors[i % treeColors.length];
        ctx.beginPath();
        ctx.arc(x, horizon - radius * (0.2 + random() * 0.6), radius, 0, Math.PI * 2);
        ctx.fill();
    }

    ctx.globalAlpha = 1;
    verticalGradient(
        ctx,
        size,
        [
            [0, '#a8c785'],
            [1, '#5f8a48'],
        ],
        horizon,
        h,
    );
    glow(ctx, w / 2, horizon, Math.max(w, h) * 0.4, 'rgba(255,250,235,1)', 0.35);

    // The arch frames the couple: posts near the sides, the curve above their heads.
    const cx = w / 2;
    const halfWidth = Math.min(w * 0.4, h * 0.42);
    const springY = h * 0.08 + halfWidth;
    ctx.save();
    ctx.shadowColor = 'rgba(60,70,50,0.35)';
    ctx.shadowBlur = unit * 0.02;
    ctx.strokeStyle = '#f8f4ec';
    ctx.lineWidth = unit * 0.035;
    ctx.beginPath();
    ctx.moveTo(cx - halfWidth, h);
    ctx.lineTo(cx - halfWidth, springY);
    ctx.arc(cx, springY, halfWidth, Math.PI, 0);
    ctx.lineTo(cx + halfWidth, h);
    ctx.stroke();
    ctx.restore();

    const flowerRandom = seededRandom(31);
    const onArch = (from: number, to: number, count: number) =>
        Array.from({ length: count }, (_, i) => {
            const angle = Math.PI * (from + ((to - from) * i) / Math.max(1, count - 1));

            return { x: cx + Math.cos(angle) * halfWidth, y: springY + Math.sin(angle) * halfWidth };
        });
    const onPost = (x: number, from: number, to: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({ x, y: h * (from + ((to - from) * i) / Math.max(1, count - 1)) }));

    floralCluster(ctx, [...onArch(1.0, 1.62, 26), ...onPost(cx - halfWidth, springY / h, Math.min(0.95, springY / h + 0.12), 6)], unit, flowerRandom);
    floralCluster(ctx, onArch(1.78, 1.96, 9), unit, flowerRandom);
    floralCluster(ctx, [...onPost(cx - halfWidth, 0.86, 1, 7), ...onPost(cx + halfWidth, 0.86, 1, 7)], unit, flowerRandom);

    petals(ctx, size, 70, ['#ffffff', '#f6c9d3', '#f3e4d6'], { top: 0.75, bottom: 1 }, 8);
};

function gothicWindow(ctx: CanvasRenderingContext2D, x: number, top: number, width: number, height: number): void {
    const half = width / 2;
    const spring = top + width * 0.85;
    ctx.beginPath();
    ctx.moveTo(x - half, top + height);
    ctx.lineTo(x - half, spring);
    ctx.quadraticCurveTo(x - half, top + width * 0.2, x, top);
    ctx.quadraticCurveTo(x + half, top + width * 0.2, x + half, spring);
    ctx.lineTo(x + half, top + height);
    ctx.closePath();
}

/** Stained glass: little panes of jewel colours inside the window's shape. */
function stainedGlass(ctx: CanvasRenderingContext2D, x: number, top: number, width: number, height: number, random: () => number): void {
    const colors = ['#2f5fb3', '#c94b5b', '#e2b34a', '#3f8f6b', '#7d4fa8', '#f1e3b3'];
    ctx.save();
    gothicWindow(ctx, x, top, width, height);
    ctx.clip();
    const pane = width / 3;

    for (let py = top; py < top + height; py += pane) {
        for (let px = x - width / 2; px < x + width / 2; px += pane) {
            ctx.fillStyle = colors[Math.floor(random() * colors.length)];
            ctx.fillRect(px, py, pane + 1, pane + 1);
        }
    }

    glow(ctx, x, top + height * 0.4, height * 0.6, 'rgba(255,250,230,1)', 0.45);
    ctx.strokeStyle = 'rgba(40,30,25,0.7)';
    ctx.lineWidth = Math.max(1, width * 0.04);

    for (let py = top; py < top + height; py += pane) {
        ctx.beginPath();
        ctx.moveTo(x - width / 2, py);
        ctx.lineTo(x + width / 2, py);
        ctx.stroke();
    }

    for (let px = x - width / 2; px < x + width / 2; px += pane) {
        ctx.beginPath();
        ctx.moveTo(px, top);
        ctx.lineTo(px, top + height);
        ctx.stroke();
    }

    ctx.restore();
    ctx.strokeStyle = '#d9c7a6';
    ctx.lineWidth = Math.max(2, width * 0.09);
    gothicWindow(ctx, x, top, width, height);
    ctx.stroke();
}

/** Inside a warm stone chapel, standing at the altar end of a petal-strewn aisle. */
const paintChapel: Paint = (ctx, size) => {
    const { w, h } = size;
    const unit = Math.min(w, h);
    const floorY = h * 0.64;
    verticalGradient(
        ctx,
        size,
        [
            [0, '#8c7356'],
            [0.5, '#d8c4a4'],
            [1, '#e9dcc4'],
        ],
        0,
        floorY,
    );

    const random = seededRandom(19);

    // The rose window high in the centre, above the couple's heads.
    const roseX = w / 2;
    const roseY = h * 0.14;
    const roseR = unit * 0.11;
    glow(ctx, roseX, roseY, roseR * 3, 'rgba(255,240,200,1)', 0.55);
    const wedgeColors = ['#2f5fb3', '#c94b5b', '#e2b34a', '#3f8f6b'];

    for (let i = 0; i < 12; i++) {
        ctx.fillStyle = wedgeColors[i % wedgeColors.length];
        ctx.beginPath();
        ctx.moveTo(roseX, roseY);
        ctx.arc(roseX, roseY, roseR, (i / 12) * Math.PI * 2, ((i + 1) / 12) * Math.PI * 2);
        ctx.closePath();
        ctx.fill();
    }

    glow(ctx, roseX, roseY, roseR, 'rgba(255,250,230,1)', 0.5);
    ctx.fillStyle = '#f1d27a';
    ctx.beginPath();
    ctx.arc(roseX, roseY, roseR * 0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#d9c7a6';
    ctx.lineWidth = Math.max(2, roseR * 0.1);
    ctx.beginPath();
    ctx.arc(roseX, roseY, roseR, 0, Math.PI * 2);
    ctx.stroke();

    // Tall windows on both walls, with light falling in towards the aisle.
    const windowWidth = unit * 0.13;
    const windowTop = h * 0.16;
    const windowHeight = h * 0.36;

    for (const x of [w * 0.13, w * 0.87]) {
        stainedGlass(ctx, x, windowTop, windowWidth, windowHeight, random);
        const towardsCentre = x < w / 2 ? 1 : -1;
        ctx.fillStyle = 'rgba(255,240,205,0.16)';
        ctx.beginPath();
        ctx.moveTo(x - windowWidth / 2, windowTop + windowHeight * 0.3);
        ctx.lineTo(x + windowWidth / 2, windowTop + windowHeight * 0.3);
        ctx.lineTo(x + towardsCentre * w * 0.3 + windowWidth, h);
        ctx.lineTo(x + towardsCentre * w * 0.3 - windowWidth, h);
        ctx.closePath();
        ctx.fill();
    }

    // Stone floor, the white runner, and wooden pews either side.
    verticalGradient(
        ctx,
        size,
        [
            [0, '#b49878'],
            [1, '#7d6249'],
        ],
        floorY,
        h,
    );
    const runnerAt = (y: number) => {
        const t = (y - floorY) / (h - floorY);

        return { left: w * (0.47 - 0.19 * t), right: w * (0.53 + 0.19 * t) };
    };
    const runnerBottom = runnerAt(h);
    ctx.fillStyle = '#f6f2ea';
    ctx.beginPath();
    ctx.moveTo(w * 0.47, floorY);
    ctx.lineTo(w * 0.53, floorY);
    ctx.lineTo(runnerBottom.right, h);
    ctx.lineTo(runnerBottom.left, h);
    ctx.closePath();
    ctx.fill();

    for (let i = 0; i < 6; i++) {
        const t = Math.pow((i + 1) / 6, 1.4);
        const y = floorY + (h - floorY) * t;
        const thickness = h * (0.012 + 0.05 * t);
        const runner = runnerAt(y);
        const gap = w * 0.02 * (0.5 + t);
        ctx.fillStyle = '#5b3b26';
        ctx.fillRect(0, y - thickness, runner.left - gap, thickness);
        ctx.fillRect(runner.right + gap, y - thickness, w - runner.right - gap, thickness);
        ctx.fillStyle = 'rgba(255,220,170,0.25)';
        ctx.fillRect(0, y - thickness, runner.left - gap, thickness * 0.2);
        ctx.fillRect(runner.right + gap, y - thickness, w - runner.right - gap, thickness * 0.2);

        // Flowers and a candle at the end of every pew.
        const bloom = unit * (0.008 + 0.02 * t);
        flower(ctx, runner.left - gap, y - thickness, bloom, BLOOMS[i % BLOOMS.length]);
        flower(ctx, runner.right + gap, y - thickness, bloom, BLOOMS[(i + 2) % BLOOMS.length]);
        glow(ctx, runner.left - gap, y - thickness - bloom * 2, bloom * 3, 'rgba(255,214,140,1)', 0.6);
        glow(ctx, runner.right + gap, y - thickness - bloom * 2, bloom * 3, 'rgba(255,214,140,1)', 0.6);
    }

    petals(ctx, { w, h }, 60, ['#f2b9c6', '#ffffff', '#e98fa6'], { top: 0.7, bottom: 1 }, 4);
};

/** An evening reception under a canopy of sheer drapes and strings of warm lights. */
const paintLights: Paint = (ctx, size) => {
    const { w, h } = size;
    const unit = Math.min(w, h);
    verticalGradient(ctx, size, [
        [0, '#0d1433'],
        [0.6, '#2a1f45'],
        [1, '#4b2d3f'],
    ]);
    bokeh(ctx, size, 55, ['rgba(255,214,150,0.9)', 'rgba(255,190,120,0.9)', 'rgba(255,240,215,0.9)'], { top: 0.55, bottom: 1 }, 63);

    // Sheer fabric swooping from the centre of the ceiling out to the sides.
    for (let i = 0; i < 4; i++) {
        const drop = h * (0.18 + i * 0.07);
        ctx.fillStyle = 'rgba(255,248,240,0.09)';

        for (const side of [0, w]) {
            ctx.beginPath();
            ctx.moveTo(w / 2, 0);
            ctx.quadraticCurveTo((w / 2 + side) / 2, drop * 1.4, side, drop);
            ctx.lineTo(side, 0);
            ctx.closePath();
            ctx.fill();
        }
    }

    for (const x of [0, w]) {
        const gradient = ctx.createLinearGradient(x, 0, x === 0 ? w * 0.14 : w * 0.86, 0);
        gradient.addColorStop(0, 'rgba(255,248,240,0.45)');
        gradient.addColorStop(1, 'rgba(255,248,240,0)');
        ctx.fillStyle = gradient;
        ctx.fillRect(x === 0 ? 0 : w * 0.86, 0, w * 0.14, h);
    }

    // Strings of lights hanging from the centre, each bulb glowing.
    const strands = 9;

    for (let i = 0; i < strands; i++) {
        const t = i / (strands - 1);
        const endX = w * t;
        const endY = h * (0.08 + Math.abs(t - 0.5) * 0.5);
        const sag = h * (0.12 + (1 - Math.abs(t - 0.5) * 2) * 0.1);
        const startX = w / 2;
        const startY = -h * 0.01;
        const controlX = (startX + endX) / 2;
        const controlY = Math.max(startY, endY) + sag;
        ctx.strokeStyle = 'rgba(30,24,30,0.6)';
        ctx.lineWidth = Math.max(1, unit * 0.002);
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(controlX, controlY, endX, endY);
        ctx.stroke();

        const bulbs = 14;

        for (let b = 1; b <= bulbs; b++) {
            const s = b / (bulbs + 1);
            const x = (1 - s) * (1 - s) * startX + 2 * (1 - s) * s * controlX + s * s * endX;
            const y = (1 - s) * (1 - s) * startY + 2 * (1 - s) * s * controlY + s * s * endY;
            glow(ctx, x, y, unit * 0.028, 'rgba(255,205,120,1)', 0.45);
            ctx.fillStyle = '#fff4d4';
            ctx.beginPath();
            ctx.arc(x, y, unit * 0.0045, 0, Math.PI * 2);
            ctx.fill();
        }
    }

    verticalGradient(
        ctx,
        size,
        [
            [0, 'rgba(255,190,120,0)'],
            [1, 'rgba(255,190,120,0.25)'],
        ],
        h * 0.75,
        h,
    );
};

function blossomBranch(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    length: number,
    width: number,
    depth: number,
    random: () => number,
): void {
    const endX = x + Math.cos(angle) * length;
    const endY = y + Math.sin(angle) * length;
    ctx.strokeStyle = '#4a2f2c';
    ctx.lineCap = 'round';
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo((x + endX) / 2 + (random() - 0.5) * length * 0.3, (y + endY) / 2 + (random() - 0.5) * length * 0.3, endX, endY);
    ctx.stroke();

    if (depth <= 1) {
        const pinks = ['#f7c6d4', '#f3aac0', '#fde4ec', '#eb93ad'];

        for (let i = 0; i < 16; i++) {
            const along = random();
            const bx = x + (endX - x) * along + (random() - 0.5) * length * 0.5;
            const by = y + (endY - y) * along + (random() - 0.5) * length * 0.5;
            ctx.globalAlpha = 0.75 + random() * 0.25;
            ctx.fillStyle = pinks[i % pinks.length];
            ctx.beginPath();
            ctx.arc(bx, by, width * (1.2 + random() * 1.6) + length * 0.04, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.globalAlpha = 1;
    }

    if (depth > 0) {
        blossomBranch(ctx, endX, endY, angle - 0.3 - random() * 0.35, length * 0.74, width * 0.65, depth - 1, random);
        blossomBranch(ctx, endX, endY, angle + 0.25 + random() * 0.35, length * 0.7, width * 0.65, depth - 1, random);
    }
}

function pagoda(ctx: CanvasRenderingContext2D, x: number, base: number, height: number): void {
    const tiers = 5;
    const tierHeight = height / (tiers + 0.6);
    ctx.fillStyle = 'rgba(150,104,128,0.55)';

    for (let i = 0; i < tiers; i++) {
        const bottom = base - i * tierHeight;
        const half = height * (0.2 - i * 0.025);
        ctx.fillRect(x - half * 0.55, bottom - tierHeight, half * 1.1, tierHeight);
        ctx.beginPath();
        ctx.moveTo(x - half * 1.15, bottom - tierHeight * 0.95);
        ctx.quadraticCurveTo(x - half * 0.6, bottom - tierHeight * 0.75, x - half * 0.45, bottom - tierHeight * 1.2);
        ctx.lineTo(x + half * 0.45, bottom - tierHeight * 1.2);
        ctx.quadraticCurveTo(x + half * 0.6, bottom - tierHeight * 0.75, x + half * 1.15, bottom - tierHeight * 0.95);
        ctx.closePath();
        ctx.fill();
    }

    ctx.fillRect(x - height * 0.006, base - tiers * tierHeight - tierHeight * 0.8, height * 0.012, tierHeight * 0.8);
}

/** Spring in Kyoto: blossom branches overhead, a pagoda in the haze, petals drifting down. */
const paintSakura: Paint = (ctx, size) => {
    const { w, h } = size;
    const unit = Math.min(w, h);
    const horizon = h * 0.63;
    verticalGradient(
        ctx,
        size,
        [
            [0, '#f4d3e0'],
            [0.6, '#fbe9e6'],
            [1, '#fdf1e6'],
        ],
        0,
        horizon,
    );
    glow(ctx, w * 0.7, h * 0.2, Math.max(w, h) * 0.4, 'rgba(255,250,240,1)', 0.6);

    // Hills and blossom trees in the distance.
    ctx.fillStyle = 'rgba(196,160,190,0.45)';
    ctx.beginPath();
    ctx.moveTo(0, horizon);
    ctx.quadraticCurveTo(w * 0.25, horizon - h * 0.12, w * 0.55, horizon - h * 0.03);
    ctx.quadraticCurveTo(w * 0.8, horizon - h * 0.1, w, horizon - h * 0.04);
    ctx.lineTo(w, horizon);
    ctx.closePath();
    ctx.fill();
    pagoda(ctx, w * 0.84, horizon, h * 0.3);
    bokeh(ctx, size, 40, ['rgba(245,170,195,0.9)', 'rgba(250,205,220,0.9)'], { top: 0.5, bottom: 0.66 }, 14);

    verticalGradient(
        ctx,
        size,
        [
            [0, '#f2d4d8'],
            [1, '#d9aab3'],
        ],
        horizon,
        h,
    );

    const random = seededRandom(57);
    blossomBranch(ctx, -w * 0.02, -h * 0.02, 0.55, unit * 0.3, unit * 0.03, 4, random);
    blossomBranch(ctx, w * 1.02, -h * 0.02, Math.PI - 0.6, unit * 0.27, unit * 0.028, 4, random);

    petals(ctx, size, 90, ['#f7c6d4', '#fde4ec', '#eb93ad'], { top: 0, bottom: 1 }, 26);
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
    garden: paintGarden,
    chapel: paintChapel,
    lights: paintLights,
    ballroom: paintBallroom,
    drapes: paintDrapes,
    sakura: paintSakura,
    paris: paintParis,
    santorini: paintSantorini,
    sunset: paintSunset,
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
