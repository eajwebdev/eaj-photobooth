import type { CaptureData } from '@/lib/captures';
import { useEffect, useState, type VideoHTMLAttributes } from 'react';

interface CaptureVideoProps extends Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src' | 'poster' | 'onError'> {
    capture: CaptureData;
    /** It could not be loaded or played. */
    onFail?: () => void;
}

/** Streamed through this server (from Google Drive), as opposed to a file it can serve in parts. */
function isStreamed(url: string): boolean {
    return url.startsWith('/api/');
}

/**
 * A boomerang, with its still showing until it plays. iPhones only play videos
 * that can be served in parts, so a streamed one is loaded whole first.
 */
export function CaptureVideo({ capture, ...props }: CaptureVideoProps) {
    return <LoadedVideo key={capture.uuid} capture={capture} {...props} />;
}

function LoadedVideo({ capture, onFail, ...props }: CaptureVideoProps) {
    const { media, poster } = capture.urls;
    const [src, setSrc] = useState<string | undefined>(isStreamed(media) ? undefined : media);

    useEffect(() => {
        if (!isStreamed(media)) {
            return;
        }

        const controller = new AbortController();
        let url: string | null = null;

        fetch(media, { signal: controller.signal })
            .then((response) => (response.ok ? response.blob() : Promise.reject(new Error(String(response.status)))))
            .then((blob) => {
                if (!controller.signal.aborted) {
                    url = URL.createObjectURL(new Blob([blob], { type: capture.mime }));
                    setSrc(url);
                }
            })
            .catch(() => {
                if (!controller.signal.aborted) {
                    onFail?.();
                }
            });

        return () => {
            controller.abort();

            if (url) {
                URL.revokeObjectURL(url);
            }
        };
        // Only a different boomerang is worth loading again.
    }, [capture.mime, media]); // eslint-disable-line react-hooks/exhaustive-deps

    return <video src={src} poster={poster ?? undefined} muted playsInline onError={() => src && onFail?.()} {...props} />;
}
