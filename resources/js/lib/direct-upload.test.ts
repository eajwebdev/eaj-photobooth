import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    averageColor,
    MAX_DIRECT_FAILURES,
    nextByte,
    plainMime,
    prepareDirectUpload,
    sendDirectly,
    sendShots,
    shouldUploadDirectly,
    type DirectUpload,
} from './direct-upload';
import type { CaptureItem } from './upload-queue';

function captureItem(overrides: Partial<CaptureItem> = {}): CaptureItem {
    return {
        kind: 'capture',
        id: 'client-uuid',
        type: 'boomerang',
        albumClientUuid: null,
        station: null,
        fields: { client_uuid: 'client-uuid', type: 'boomerang' },
        files: [{ field: 'media', name: 'boomerang.mp4', blob: new Blob(['12345678'], { type: 'video/mp4' }) }],
        createdAt: 0,
        attempts: 0,
        nextAttemptAt: 0,
        state: 'pending',
        ...overrides,
    };
}

/** Answers uploads with the given status, and records what was sent. */
function fakeXhr(status: number, body = '{"id":"drive-file"}') {
    const sent: { url: string; size: number; range: string | null }[] = [];

    vi.stubGlobal(
        'XMLHttpRequest',
        class {
            status = status;
            responseText = body;
            upload: { onprogress?: (event: { loaded: number }) => void } = {};
            onload?: () => void;
            private url = '';
            private range: string | null = null;
            open(_method: string, url: string) {
                this.url = url;
            }
            setRequestHeader(_name: string, value: string) {
                this.range = value;
            }
            send(blob: Blob) {
                sent.push({ url: this.url, size: blob.size, range: this.range });
                this.upload.onprogress?.({ loaded: blob.size });
                this.onload?.();
            }
        },
    );

    return sent;
}

/** Answers each URL, and records the JSON bodies posted to it. */
function fakeFetch(
    answers: Record<string, () => { ok: boolean; status: number; headers: Headers; json: () => Promise<unknown>; text: () => Promise<string> }>,
) {
    const bodies: Record<string, unknown> & { calls: string[] } = { calls: [] };

    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        bodies.calls.push(url);

        if (typeof init?.body === 'string') {
            bodies[url] = JSON.parse(init.body);
        }

        return answers[url]();
    });

    return bodies;
}

const answer = (status: number, data: unknown = {}, headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => data,
    text: async () => JSON.stringify(data),
});

const opened = () => answer(201, { data: { mode: 'drive', ticket: 'sealed', urls: ['https://google/upload'] } });
const ignore = () => undefined;
const noSave = async () => undefined;

afterEach(() => vi.unstubAllGlobals());

describe('plainMime', () => {
    it('drops the codecs', () => {
        expect(plainMime({ name: 'a.webm', blob: new Blob([], { type: 'video/webm;codecs=vp9' }) })).toBe('video/webm');
    });

    it('falls back to the file name when the browser gave no type', () => {
        expect(plainMime({ name: 'signature.png', blob: new Blob([]) })).toBe('image/png');
    });
});

describe('nextByte', () => {
    it('continues after the last byte Google has', () => {
        expect(nextByte('bytes=0-262143')).toBe(262144);
    });

    it('starts over when nothing arrived', () => {
        expect(nextByte(null)).toBe(0);
    });
});

describe('shouldUploadDirectly', () => {
    it('gives up on Drive after too many failures', () => {
        expect(shouldUploadDirectly({ directFailures: MAX_DIRECT_FAILURES - 1 })).toBe(true);
        expect(shouldUploadDirectly({ directFailures: MAX_DIRECT_FAILURES })).toBe(false);
    });

    it('stays with the server once it was chosen', () => {
        expect(shouldUploadDirectly({ viaServer: true })).toBe(false);
    });
});

describe('sendDirectly', () => {
    it('sends the file to Drive and confirms it with the server', async () => {
        const sent = fakeXhr(200);
        const bodies = fakeFetch({
            '/api/direct-uploads': opened,
            '/api/direct-captures': () => answer(201, { data: { uuid: 'saved' } }),
        });

        const outcome = await sendDirectly(captureItem(), noSave, ignore);

        expect(outcome).toEqual({ kind: 'done', status: 201, body: { data: { uuid: 'saved' } } });
        expect(sent).toEqual([{ url: 'https://google/upload', size: 8, range: null }]);
        expect(bodies['/api/direct-captures']).toEqual({
            client_uuid: 'client-uuid',
            type: 'boomerang',
            ticket: 'sealed',
            file_ids: ['drive-file'],
        });
    });

    it('resumes an interrupted file where Google stopped', async () => {
        const sent = fakeXhr(200);
        fakeFetch({
            'https://google/upload': () => answer(308, {}, { Range: 'bytes=0-4' }),
            '/api/direct-captures': () => answer(201),
        });
        const direct: DirectUpload = { ticket: 'sealed', files: [{ url: 'https://google/upload', id: null, started: true }] };

        const outcome = await sendDirectly(captureItem({ direct }), noSave, ignore);

        expect(outcome.kind).toBe('done');
        expect(sent).toEqual([{ url: 'https://google/upload', size: 3, range: 'bytes 5-7/8' }]);
    });

    it('does not send a file again that Google already has', async () => {
        const sent = fakeXhr(200);
        fakeFetch({ '/api/direct-captures': () => answer(201) });
        const direct: DirectUpload = { ticket: 'sealed', files: [{ url: 'https://google/upload', id: 'drive-file', started: true }] };

        await sendDirectly(captureItem({ direct }), noSave, ignore);

        expect(sent).toEqual([]);
    });

    it('uses the server when it asks for the files', async () => {
        fakeFetch({ '/api/direct-uploads': () => answer(200, { data: { mode: 'server' } }) });

        expect(await sendDirectly(captureItem(), noSave, ignore)).toEqual({ kind: 'server' });
    });

    it('asks for new links when the old ones expired', async () => {
        fakeXhr(404, '');
        fakeFetch({ '/api/direct-uploads': opened });
        const saved: (DirectUpload | undefined)[] = [];

        const outcome = await sendDirectly(captureItem(), async (direct) => void saved.push(direct), ignore);

        expect(outcome).toEqual({ kind: 'retry', counts: true });
        expect(saved.at(-1)).toBeUndefined();
    });

    it('does not blame Drive when the server cannot be reached', async () => {
        fakeFetch({
            '/api/direct-uploads': () => {
                throw new TypeError('Failed to fetch');
            },
        });

        expect(await sendDirectly(captureItem(), noSave, ignore)).toEqual({ kind: 'retry', counts: false });
    });

    it('counts a failure when the server cannot reach Drive', async () => {
        fakeFetch({ '/api/direct-uploads': () => answer(503) });

        expect(await sendDirectly(captureItem(), noSave, ignore)).toEqual({ kind: 'retry', counts: true });
    });

    it('uses the server when the upload could not be confirmed', async () => {
        fakeXhr(200);
        fakeFetch({ '/api/direct-uploads': opened, '/api/direct-captures': () => answer(422) });

        expect(await sendDirectly(captureItem(), noSave, ignore)).toEqual({ kind: 'server' });
    });
});

describe('averageColor', () => {
    it('averages the pixels and ignores transparency', () => {
        expect(averageColor(new Uint8ClampedArray([255, 0, 0, 255, 1, 0, 16, 0]))).toBe('#800008');
    });
});

describe('prepareDirectUpload', () => {
    it('lets saving start without asking for links again', async () => {
        fakeXhr(200);
        const bodies = fakeFetch({ '/api/direct-uploads': opened, '/api/direct-captures': () => answer(201) });
        const item = captureItem({ id: 'prepared' });
        prepareDirectUpload(item.id, item.type, item.files, null);

        const outcome = await sendDirectly(item, noSave, ignore);

        expect(outcome.kind).toBe('done');
        expect(bodies.calls).toEqual(['/api/direct-uploads', '/api/direct-captures']);
    });

    it('asks for new links when the photo changed after preparing', async () => {
        fakeXhr(200);
        const bodies = fakeFetch({ '/api/direct-uploads': opened, '/api/direct-captures': () => answer(201) });
        const item = captureItem({ id: 'changed' });
        prepareDirectUpload(item.id, item.type, [{ ...item.files[0], blob: new Blob(['other']) }], null);

        await sendDirectly(item, noSave, ignore);

        expect(bodies.calls).toEqual(['/api/direct-uploads', '/api/direct-uploads', '/api/direct-captures']);
    });

    it('asks again when preparing failed', async () => {
        fakeXhr(200);
        let first = true;
        fakeFetch({
            '/api/direct-uploads': () => {
                const result = first ? answer(503) : opened();
                first = false;

                return result;
            },
            '/api/direct-captures': () => answer(201),
        });
        const item = captureItem({ id: 'failed-prepare' });
        prepareDirectUpload(item.id, item.type, item.files, null);

        expect((await sendDirectly(item, noSave, ignore)).kind).toBe('done');
    });
});

describe('raw shots', () => {
    const shot = { field: 'shots[]', name: 'shot-1.jpg', blob: new Blob(['raw'], { type: 'image/jpeg' }) };

    it('are left out of the photo upload', async () => {
        const sent = fakeXhr(200);
        fakeFetch({ '/api/direct-uploads': opened, '/api/direct-captures': () => answer(201) });

        await sendDirectly(captureItem({ id: 'with-shots', files: [...captureItem().files, shot] }), noSave, ignore);

        expect(sent.map((file) => file.size)).toEqual([8]);
    });

    it('are sent with the ticket of their photo', async () => {
        fakeXhr(200);
        const bodies = fakeFetch({ '/api/direct-uploads': opened, '/api/direct-captures/shots': () => answer(200) });

        const outcome = await sendShots(captureItem({ files: [shot], saved: true, captureTicket: 'photo-ticket' }), noSave);

        expect(outcome.kind).toBe('done');
        expect(bodies['/api/direct-uploads']).toMatchObject({ capture_ticket: 'photo-ticket' });
        expect(bodies['/api/direct-captures/shots']).toEqual({ client_uuid: 'client-uuid', ticket: 'sealed', file_ids: ['drive-file'] });
    });

    it('are given up when the photo no longer wants them', async () => {
        fakeFetch({ '/api/direct-uploads': () => answer(409) });

        expect(await sendShots(captureItem({ files: [shot], saved: true, captureTicket: 'photo-ticket' }), noSave)).toEqual({ kind: 'server' });
    });

    it('are kept for later when Drive is unavailable', async () => {
        fakeFetch({ '/api/direct-uploads': () => answer(503) });

        expect((await sendShots(captureItem({ files: [shot], saved: true, captureTicket: 'photo-ticket' }), noSave)).kind).toBe('retry');
    });
});
