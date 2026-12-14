import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCameraSource, setCameraSource } from './camera-source';
import { bridgeCommand, changeDslrSetting, checkDslr, isSameFrame } from './dslr';

const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));

afterEach(() => vi.unstubAllGlobals());

describe('camera source', () => {
    it('uses the device camera until DSLR is chosen, and remembers the choice', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('window', {
            localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) },
        });

        expect(getCameraSource()).toBe('device');
        expect(setCameraSource('dslr')).toBe(true);
        expect(getCameraSource()).toBe('dslr');
        setCameraSource('device');
        expect(getCameraSource()).toBe('device');
    });

    it('falls back to the device camera when storage is blocked', () => {
        vi.stubGlobal('window', {});

        expect(setCameraSource('dslr')).toBe(false);
        expect(getCameraSource()).toBe('device');
    });
});

describe('DSLR check', () => {
    it('passes when the bridge reports a camera', async () => {
        answer(200, { ready: true, error: null, camera: { id: '123', name: 'Canon EOS R50' } });

        await expect(checkDslr()).resolves.toEqual({ id: '123', name: 'Canon EOS R50' });
    });

    it('says which part is missing', async () => {
        answer(200, { ready: false, error: 'no-camera' });

        await expect(checkDslr()).rejects.toMatchObject({ kind: 'no-camera' });
    });

    it('reports a bridge that is not running', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

        await expect(checkDslr()).rejects.toMatchObject({ kind: 'no-bridge' });
    });

    it('asks for a new download when the running bridge is too old', async () => {
        answer(404, { error: 'not-found' });

        await expect(checkDslr()).rejects.toMatchObject({ kind: 'old-bridge' });
    });

    it('does not show unknown bridge errors as they are', async () => {
        answer(502, { error: 'something-new' });

        await expect(checkDslr()).rejects.toMatchObject({ kind: 'no-app' });
    });
});

describe('DSLR settings', () => {
    it('keeps the plus sign and slashes in values', async () => {
        answer(200, { settings: [{ name: 'exposurecompensation', value: '+0.3', options: ['0.0', '+0.3'] }] });

        await expect(changeDslrSetting('exposurecompensation', '+0.3')).resolves.toHaveLength(1);
        expect(vi.mocked(fetch).mock.calls[0][0]).toContain('value=%2B0.3');
    });

    it('explains a value the camera refuses', async () => {
        answer(422, { error: 'not-accepted' });

        await expect(changeDslrSetting('iso', '99')).rejects.toMatchObject({ kind: 'not-accepted' });
    });
});

it('tells a frozen live view from a moving one', () => {
    expect(isSameFrame(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(isSameFrame(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(isSameFrame(new Uint8Array([1, 2, 3]), new Uint8Array())).toBe(false);
});

it('starts the bridge for this booth address only', () => {
    expect(bridgeCommand('https://photos.example.com')).toContain('-Site https://photos.example.com');
});
