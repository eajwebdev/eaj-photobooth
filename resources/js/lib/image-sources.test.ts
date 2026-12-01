import { describe, expect, it } from 'vitest';
import { alternateSource, retryDelay, sourceForAttempt } from './image-sources';

const thumb = 'https://lh3.googleusercontent.com/d/abc_DEF-1=w520';

describe('alternateSource', () => {
    it('keeps the photo and its size', () => {
        expect(alternateSource(thumb)).toBe('https://drive.google.com/thumbnail?id=abc_DEF-1&sz=w520');
    });

    it('asks for a large copy of a full-size photo', () => {
        expect(alternateSource('https://lh3.googleusercontent.com/d/abc=s0')).toBe('https://drive.google.com/thumbnail?id=abc&sz=w2000');
    });

    it('has none for photos on this server', () => {
        expect(alternateSource('/storage/thumbs/1.jpg')).toBeNull();
    });
});

describe('sourceForAttempt', () => {
    it('tries the normal address twice, then the other one, then the server', () => {
        expect([0, 1, 2, 3].map((attempt) => sourceForAttempt(thumb, attempt, '/download'))).toEqual([
            thumb,
            thumb,
            'https://drive.google.com/thumbnail?id=abc_DEF-1&sz=w520',
            '/download',
        ]);
    });

    it('goes back to the normal address without a last resort', () => {
        expect(sourceForAttempt(thumb, 3)).toBe(thumb);
    });
});

describe('retryDelay', () => {
    it('waits longer each time and then gives up', () => {
        expect([0, 1, 2, 3, 6].map(retryDelay)).toEqual([1500, 4000, 10_000, 30_000, null]);
    });
});
