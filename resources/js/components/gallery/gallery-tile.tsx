import { CaptureImage } from '@/components/gallery/capture-image';
import { HeartButton } from '@/components/gallery/heart-button';
import type { CaptureData } from '@/lib/captures';
import { rememberTile } from '@/lib/tile-origin';
import { cn } from '@/lib/utils';
import { Crown, Play } from 'lucide-react';
import { memo, useState, type CSSProperties } from 'react';

interface GalleryTileProps {
    capture: CaptureData;
    onOpen: (capture: CaptureData) => void;
    /** Show the heart button (the hearts module is on). */
    hearts?: boolean;
}

export function tileRatio(capture: Pick<CaptureData, 'width' | 'height'>): number {
    return capture.width && capture.height ? capture.height / capture.width : 1.5;
}

/**
 * One photo in the grid: the dominant colour and a soft gold shimmer fill the
 * space until the 520px thumbnail fades in. Boomerangs show their still and
 * play when opened, so scrolling stays smooth and light on data.
 */
export const GalleryTile = memo(function GalleryTile({ capture, onOpen, hearts = false }: GalleryTileProps) {
    const [loaded, setLoaded] = useState(false);
    const ratio = tileRatio(capture);

    return (
        <div
            className="group relative w-full overflow-hidden rounded-[3px] shadow-[0_10px_24px_rgb(0_0_0/0.35)]"
            style={
                {
                    aspectRatio: `${capture.width ?? 2} / ${capture.height ?? 3}`,
                    backgroundColor: capture.dominant_color ?? '#132A63',
                    contentVisibility: 'auto',
                    containIntrinsicSize: `auto ${Math.round(260 * ratio)}px`,
                } as CSSProperties
            }
        >
            <button
                type="button"
                onClick={(event) => {
                    rememberTile(event.currentTarget);
                    onOpen(capture);
                }}
                aria-label={capture.guest_name ? `Open photo from ${capture.guest_name}` : 'Open photo'}
                className="focus-visible:outline-gold-light absolute inset-0 block size-full transition-transform duration-200 active:scale-[0.985]"
            >
                {!loaded && <span className="je-shimmer absolute inset-0" aria-hidden="true" />}

                <CaptureImage
                    src={capture.urls.thumb}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onLoad={() => setLoaded(true)}
                    className={cn('absolute inset-0 size-full object-cover transition-opacity duration-500', loaded ? 'opacity-100' : 'opacity-0')}
                />

                {capture.type === 'boomerang' && (
                    <span
                        className="border-gold-light/40 bg-navy/60 absolute top-1/2 left-1/2 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border"
                        aria-hidden="true"
                    >
                        <Play className="text-gold-light ml-0.5 size-5" fill="currentColor" />
                    </span>
                )}

                {capture.is_couple_favourite && (
                    <span
                        className="bg-navy/60 absolute top-2 right-2 flex size-8 items-center justify-center rounded-full"
                        title="The couple's favourite"
                    >
                        <Crown className="text-gold size-4" aria-label="The couple's favourite" />
                    </span>
                )}

                {capture.guest_name && (
                    // One line over a deep shade: collages end in a white footer, and two-column phone tiles are narrow.
                    <span className="font-display absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/80 via-black/45 to-transparent px-3 pt-8 pr-16 pb-2.5 text-left text-sm text-white italic">
                        {capture.guest_name}
                    </span>
                )}
            </button>

            {hearts && (
                <span className="absolute right-2 bottom-2">
                    <HeartButton uuid={capture.uuid} count={capture.hearts_count ?? 0} />
                </span>
            )}
        </div>
    );
});
