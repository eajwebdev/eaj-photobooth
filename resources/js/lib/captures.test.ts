import { describe, expect, it } from 'vitest';
import { downloadName, type CaptureData } from './captures';

const capture = (mime: string, media: string) => ({ id: 41, mime, urls: { media } }) as CaptureData;

describe('downloadName', () => {
    it('is a friendly photo name for a photo in Google Drive', () => {
        expect(downloadName(capture('image/jpeg', 'https://lh3.googleusercontent.com/d/abc=s0'), 'Wedding')).toBe('Wedding-0041.jpg');
    });

    it('keeps the video type of a boomerang', () => {
        expect(downloadName(capture('video/webm', '/api/captures/abc/download?view=1'), 'Wedding')).toBe('Wedding-0041.webm');
    });
});
