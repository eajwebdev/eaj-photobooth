import { retryDelay, sourceForAttempt } from '@/lib/image-sources';
import { useEffect, useState, type ImgHTMLAttributes } from 'react';

interface CaptureImageProps extends ImgHTMLAttributes<HTMLImageElement> {
    src: string;
    /** Loaded through this server when Google will not serve the photo. Only for a single opened photo. */
    lastResort?: string;
}

/** A photo that tries again by itself when it does not load, instead of staying blank. */
export function CaptureImage({ src, ...props }: CaptureImageProps) {
    // A new photo starts with a clean slate.
    return <RetryingImage key={src} src={src} {...props} />;
}

function RetryingImage({ src, lastResort, ...props }: CaptureImageProps) {
    const [attempt, setAttempt] = useState(0);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const delay = failed ? retryDelay(attempt) : null;

        if (delay === null) {
            return;
        }

        const timer = window.setTimeout(() => {
            setAttempt(attempt + 1);
            setFailed(false);
        }, delay);

        return () => window.clearTimeout(timer);
    }, [attempt, failed]);

    if (failed) {
        return null;
    }

    return <img key={attempt} src={sourceForAttempt(src, attempt, lastResort)} onError={() => setFailed(true)} {...props} />;
}
