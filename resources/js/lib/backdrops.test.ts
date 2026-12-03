import { FRAME_BUDGET_MS, GIVE_UP_MS, maskAlpha, pickQualityStep, seededRandom, smoothMask } from '@/lib/backdrops';
import { describe, expect, it } from 'vitest';

describe('maskAlpha', () => {
    it('keeps the room fully hidden below 0.3 and the guest fully shown above 0.7', () => {
        expect(maskAlpha(0)).toBe(0);
        expect(maskAlpha(0.3)).toBe(0);
        expect(maskAlpha(0.7)).toBe(255);
        expect(maskAlpha(1)).toBe(255);
    });

    it('blends the edge smoothly in between', () => {
        expect(maskAlpha(0.5)).toBe(128);
        expect(maskAlpha(0.4)).toBeGreaterThan(0);
        expect(maskAlpha(0.4)).toBeLessThan(maskAlpha(0.6));
    });
});

describe('smoothMask', () => {
    it('moves each value part of the way towards the new frame', () => {
        const running = new Float32Array([0, 1, 0.5]);

        smoothMask(running, new Float32Array([1, 0, 0.5]), 0.6);

        expect(Array.from(running).map((value) => Number(value.toFixed(2)))).toEqual([0.6, 0.4, 0.5]);
    });
});

describe('pickQualityStep', () => {
    it('keeps the quality while the phone keeps up', () => {
        expect(pickQualityStep(FRAME_BUDGET_MS - 1, 0, 3)).toBe('keep');
    });

    it('steps down to a lighter level when the phone falls behind', () => {
        expect(pickQualityStep(FRAME_BUDGET_MS + 1, 0, 3)).toBe('lighter');
        expect(pickQualityStep(FRAME_BUDGET_MS + 1, 1, 3)).toBe('lighter');
    });

    it('stays on the lightest level unless the phone is far too slow', () => {
        expect(pickQualityStep(GIVE_UP_MS - 1, 2, 3)).toBe('keep');
        expect(pickQualityStep(GIVE_UP_MS + 1, 2, 3)).toBe('off');
    });
});

describe('seededRandom', () => {
    it('paints a scene the same way every time', () => {
        const first = seededRandom(42);
        const second = seededRandom(42);

        expect([first(), first(), first()]).toEqual([second(), second(), second()]);
    });
});
