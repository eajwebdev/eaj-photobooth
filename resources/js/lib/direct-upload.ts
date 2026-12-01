import type { CaptureItem, QueuedFile } from '@/lib/upload-queue';

/**
 * Sends a capture's files straight from this device to Google Drive, so they
 * never pass through the server. Upload links last a week and are kept with
 * the queued item, so an interrupted upload resumes where it stopped.
 *
 * The photo guests see goes first (its links are prepared while the guest is
 * still reviewing it); the raw shots follow once it is in the gallery.
 */

export const SHOTS_FIELD = 'shots[]';

/** After this many failures the capture goes through the server instead. */
export const MAX_DIRECT_FAILURES = 5;

const REQUEST_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

export interface DirectFile {
    url: string;
    /** The Drive file ID, once Google has the whole file. */
    id: string | null;
    /** True once any bytes may have been sent, so a retry asks Google how far it got. */
    started: boolean;
}

export interface DirectUpload {
    ticket: string;
    files: DirectFile[];
}

export type DirectOutcome =
    | { kind: 'done'; status: number; body: Record<string, unknown> | null }
    /** Use POST /api/captures instead, from now on. */
    | { kind: 'server' }
    /** Try again later; `counts` is false when it was only the Wi-Fi. */
    | { kind: 'retry'; counts: boolean };

const MIME_BY_EXTENSION: Record<string, string> = {
    jpg: 'image/jpeg',
    png: 'image/png',
    mp4: 'video/mp4',
    webm: 'video/webm',
    gif: 'image/gif',
};

/** The plain type of a file: no ";codecs=…", and guessed from its name when the browser gave none. */
export function plainMime(file: Pick<QueuedFile, 'name' | 'blob'>): string {
    const type = file.blob.type.split(';')[0].trim().toLowerCase();

    return type || MIME_BY_EXTENSION[file.name.split('.').pop()?.toLowerCase() ?? ''] || 'application/octet-stream';
}

/** First byte Google still needs, from its "Range: bytes=0-262143" answer (no header means none arrived). */
export function nextByte(range: string | null): number {
    const match = range?.match(/^bytes=0-(\d+)$/);

    return match ? Number(match[1]) + 1 : 0;
}

export function shouldUploadDirectly(item: Pick<CaptureItem, 'viaServer' | 'directFailures'>): boolean {
    return !item.viaServer && (item.directFailures ?? 0) < MAX_DIRECT_FAILURES;
}

async function postJson(url: string, payload: unknown): Promise<{ status: number; body: Record<string, unknown> | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal,
        });

        return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
    } catch {
        return { status: 0, body: null };
    } finally {
        clearTimeout(timer);
    }
}

function fileId(text: string): string | null {
    try {
        const id = (JSON.parse(text) as { id?: unknown }).id;

        return typeof id === 'string' && id !== '' ? id : null;
    } catch {
        return null;
    }
}

function putBytes(
    url: string,
    blob: Blob,
    from: number,
    mime: string,
    onProgress: (sent: number) => void,
): Promise<{ status: number; text: string }> {
    return new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', url);
        xhr.timeout = UPLOAD_TIMEOUT_MS;

        if (from > 0) {
            xhr.setRequestHeader('Content-Range', `bytes ${from}-${blob.size - 1}/${blob.size}`);
        }

        xhr.upload.onprogress = (event) => onProgress(from + event.loaded);
        xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
        xhr.onerror = () => resolve({ status: 0, text: '' });
        xhr.ontimeout = () => resolve({ status: 0, text: '' });
        // A typed slice, so the browser sends the type promised when the link was made.
        xhr.send(blob.slice(from, blob.size, mime));
    });
}

type SentFile = { id: string } | { id: null; expired: boolean };

/** A 4xx other than rate limiting means Google will never take this link again. */
function isExpired(status: number): boolean {
    return status >= 400 && status < 500 && status !== 429;
}

/** Sends one file, resuming when an earlier try may have sent part of it. */
async function sendFile(direct: DirectFile, file: QueuedFile, onProgress: (sent: number) => void): Promise<SentFile> {
    const { blob } = file;
    let from = 0;

    if (direct.started) {
        const answer = await fetch(direct.url, { method: 'PUT', headers: { 'Content-Range': `bytes */${blob.size}` } }).catch(() => null);

        if (!answer) {
            return { id: null, expired: false };
        }

        if (answer.ok) {
            const id = fileId(await answer.text());

            return id ? { id } : { id: null, expired: true };
        }

        if (answer.status !== 308) {
            return { id: null, expired: isExpired(answer.status) };
        }

        from = nextByte(answer.headers.get('Range'));
    }

    const { status, text } = await putBytes(direct.url, blob, from, plainMime(file), onProgress);
    const id = status >= 200 && status < 300 ? fileId(text) : null;

    return id ? { id } : { id: null, expired: isExpired(status) };
}

/** The average colour of some pixels (RGBA bytes) as "#rrggbb". */
export function averageColor(pixels: Uint8ClampedArray): string {
    const sums = [0, 0, 0];
    const count = pixels.length / 4;

    for (let index = 0; index < pixels.length; index += 4) {
        sums[0] += pixels[index];
        sums[1] += pixels[index + 1];
        sums[2] += pixels[index + 2];
    }

    return `#${sums
        .map((sum) =>
            Math.round(sum / count)
                .toString(16)
                .padStart(2, '0'),
        )
        .join('')}`;
}

/**
 * The size and main colour of the picture; the server never sees it, so it
 * cannot measure them. A boomerang is already measured; its colour comes from
 * the poster.
 */
async function measuredFields(item: CaptureItem): Promise<Record<string, string>> {
    const picture = item.files.find((file) => file.field === (item.type === 'collage' ? 'media' : 'poster'));

    if (!picture || typeof createImageBitmap === 'undefined') {
        return item.fields;
    }

    try {
        const bitmap = await createImageBitmap(picture.blob);
        const fields = { ...item.fields };

        if (item.type === 'collage') {
            fields.width = String(bitmap.width);
            fields.height = String(bitmap.height);
        }

        const canvas = document.createElement('canvas');
        canvas.width = 16;
        canvas.height = 16;
        const context = canvas.getContext('2d');

        if (context) {
            context.drawImage(bitmap, 0, 0, 16, 16);
            fields.dominant_color = averageColor(context.getImageData(0, 0, 16, 16).data);
        }

        bitmap.close();

        return fields;
    } catch {
        return item.fields;
    }
}

type OpenResult = { kind: 'opened'; direct: DirectUpload } | Exclude<DirectOutcome, { kind: 'done' }>;

/** Asks the server for one upload link per file. */
async function openLinks(
    id: string,
    type: CaptureItem['type'],
    files: QueuedFile[],
    station: string | null,
    captureTicket?: string,
): Promise<OpenResult> {
    const { status, body } = await postJson('/api/direct-uploads', {
        client_uuid: id,
        type,
        files: files.map((file) => ({ field: file.field, mime: plainMime(file), size: file.blob.size })),
        ...(station ? { station } : {}),
        ...(captureTicket ? { capture_ticket: captureTicket } : {}),
    });
    const data = body?.data as { mode?: string; ticket?: string; urls?: string[] } | undefined;

    if (status === 0) {
        return { kind: 'retry', counts: false };
    }

    if (status === 408 || status === 429 || status >= 500) {
        return { kind: 'retry', counts: true };
    }

    if (data?.mode !== 'drive' || !data.ticket || data.urls?.length !== files.length) {
        return { kind: 'server' };
    }

    return { kind: 'opened', direct: { ticket: data.ticket, files: data.urls.map((url) => ({ url, id: null, started: false })) } };
}

/** The links asked for while the guest is still looking at the photo. Only the latest photo's are kept. */
let prepared: { key: string; links: Promise<OpenResult> } | null = null;

function keyFor(id: string, files: QueuedFile[]): string {
    return [id, ...files.map((file) => `${file.field}:${plainMime(file)}:${file.blob.size}`)].join('|');
}

/** Call when a photo is ready but not saved yet, so saving it can start uploading at once. */
export function prepareDirectUpload(id: string, type: CaptureItem['type'], allFiles: QueuedFile[], station: string | null): void {
    const files = mainFiles(allFiles);
    const key = keyFor(id, files);

    if (prepared?.key === key || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        return;
    }

    prepared = { key, links: openLinks(id, type, files, station) };
}

/** The prepared links if they fit these exact files; otherwise null. */
async function takePrepared(id: string, files: QueuedFile[]): Promise<DirectUpload | null> {
    if (prepared?.key !== keyFor(id, files)) {
        return null;
    }

    const { links } = prepared;
    prepared = null;
    const result = await links;

    return result.kind === 'opened' ? result.direct : null;
}

function mainFiles(files: QueuedFile[]): QueuedFile[] {
    return files.filter((file) => file.field !== SHOTS_FIELD);
}

type SendResult = { kind: 'sent'; ticket: string; ids: string[] } | Exclude<DirectOutcome, { kind: 'done' }>;

/** Sends the files through their links, remembering what Google already has. */
async function sendFiles(
    direct: DirectUpload,
    files: QueuedFile[],
    save: (direct: DirectUpload | undefined) => Promise<void>,
    onProgress: (fraction: number) => void,
): Promise<SendResult> {
    const { ticket, files: before } = direct;
    await save({ ticket, files: before.map((file) => ({ ...file, started: true })) });

    const total = files.reduce((sum, file) => sum + file.blob.size, 0);
    const sent = files.map((file, index) => (before[index].id ? file.blob.size : 0));

    const results = await Promise.all(
        files.map((file, index): Promise<SentFile> | SentFile => {
            const { id } = before[index];

            return id !== null
                ? { id }
                : sendFile(before[index], file, (bytes) => {
                      sent[index] = bytes;
                      onProgress(Math.min(1, sent.reduce((sum, value) => sum + value, 0) / total));
                  });
        }),
    );

    // A dead link cannot be revived: ask for new ones next time.
    if (results.some((result) => result.id === null && result.expired)) {
        await save(undefined);

        return { kind: 'retry', counts: true };
    }

    await save({ ticket, files: before.map((file, index) => ({ ...file, started: true, id: results[index].id })) });
    const ids = results.map((result) => result.id).filter((id): id is string => id !== null);

    if (ids.length < files.length) {
        return { kind: 'retry', counts: typeof navigator === 'undefined' || navigator.onLine !== false };
    }

    return { kind: 'sent', ticket, ids };
}

/** What the server's answer to a finished upload means. */
function outcomeFor({ status, body }: { status: number; body: Record<string, unknown> | null }): DirectOutcome {
    if (status >= 200 && status < 300) {
        return { kind: 'done', status, body };
    }

    if (status === 0) {
        return { kind: 'retry', counts: false };
    }

    // Refused for good: the server path either accepts it or gives guests the exact reason.
    return isExpired(status) && status !== 408 ? { kind: 'server' } : { kind: 'retry', counts: true };
}

/**
 * One try at sending the photo through Drive, without its raw shots. `save`
 * keeps what is done so far with the queued item, so closing the page loses
 * nothing.
 */
export async function sendDirectly(
    item: CaptureItem,
    save: (direct: DirectUpload | undefined) => Promise<void>,
    onProgress: (fraction: number) => void,
): Promise<DirectOutcome> {
    const files = mainFiles(item.files);
    let direct = item.direct ?? (await takePrepared(item.id, files));

    if (!direct) {
        const opened = await openLinks(item.id, item.type, files, item.station);

        if (opened.kind !== 'opened') {
            return opened;
        }

        direct = opened.direct;
    }

    // Measured while the files are on their way, so it costs no time.
    const [result, fields] = await Promise.all([sendFiles(direct, files, save, onProgress), measuredFields(item)]);

    if (result.kind !== 'sent') {
        return result;
    }

    return outcomeFor(
        await postJson('/api/direct-captures', {
            ...fields,
            ...(item.station ? { station: item.station } : {}),
            ticket: result.ticket,
            file_ids: result.ids,
        }),
    );
}

/** One try at sending the raw shots of a photo that is already in the gallery. "server" means they are not wanted any more. */
export async function sendShots(item: CaptureItem, save: (direct: DirectUpload | undefined) => Promise<void>): Promise<DirectOutcome> {
    let { direct } = item;

    if (!direct) {
        const opened = await openLinks(item.id, item.type, item.files, item.station, item.captureTicket);

        if (opened.kind !== 'opened') {
            return opened;
        }

        direct = opened.direct;
    }

    const result = await sendFiles(direct, item.files, save, () => undefined);

    if (result.kind !== 'sent') {
        return result;
    }

    return outcomeFor(await postJson('/api/direct-captures/shots', { client_uuid: item.id, ticket: result.ticket, file_ids: result.ids }));
}
