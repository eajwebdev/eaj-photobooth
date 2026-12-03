import { IconButton } from '@/components/chapel/icon-button';
import type { BackdropStatus } from '@/hooks/use-backdrop';
import { BACKDROPS, backdropThumbnail, type BackdropSlug } from '@/lib/backdrops';
import { cn } from '@/lib/utils';
import { Ban, ImagePlus } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

interface BackdropButtonProps {
    open: boolean;
    active: boolean;
    disabled?: boolean;
    onToggle: () => void;
}

/** Opens the backdrop row; glows gold while a backdrop is on. */
export function BackdropButton({ open, active, disabled = false, onToggle }: BackdropButtonProps) {
    return (
        <IconButton
            aria-label="Backdrops"
            aria-expanded={open}
            variant="frosted"
            onClick={onToggle}
            disabled={disabled}
            className={cn(active && 'ring-gold text-gold-light ring-2')}
        >
            <ImagePlus />
        </IconButton>
    );
}

interface BackdropPanelProps {
    open: boolean;
    selected: BackdropSlug | null;
    status: BackdropStatus;
    onSelect: (slug: BackdropSlug | null) => void;
    className?: string;
}

const STATUS_COPY: Partial<Record<BackdropStatus, string>> = {
    loading: 'Getting the backdrop ready…',
    slow: 'Backdrops are too slow on this phone, so we turned them off.',
    error: 'Backdrops could not start on this phone.',
};

/** The backdrops as round thumbnails: tap one to step into it, or "None" for the real room. */
export function BackdropPanel({ open, selected, status, onSelect, className }: BackdropPanelProps) {
    const message = STATUS_COPY[status];

    return (
        <AnimatePresence>
            {open && (
                <motion.div
                    initial={{ opacity: 0, y: -8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.2 }}
                    className={cn('frosted flex max-w-[min(92vw,40rem)] min-w-0 flex-col gap-2 rounded-3xl p-3', className)}
                >
                    <div role="radiogroup" aria-label="Backdrops" className="flex gap-3 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
                        <Choice label="None" checked={selected === null} onSelect={() => onSelect(null)}>
                            <Ban className="text-mist/70 size-6" strokeWidth={1.5} />
                        </Choice>
                        {BACKDROPS.map((backdrop) => (
                            <Choice key={backdrop.slug} label={backdrop.label} checked={selected === backdrop.slug} onSelect={() => onSelect(backdrop.slug)}>
                                <img src={backdropThumbnail(backdrop.slug)} alt="" className="size-full object-cover" />
                            </Choice>
                        ))}
                    </div>
                    {message && (
                        <p role="status" className="text-mist/85 px-1 text-center text-sm">
                            {message}
                        </p>
                    )}
                </motion.div>
            )}
        </AnimatePresence>
    );
}

function Choice({ label, checked, onSelect, children }: { label: string; checked: boolean; onSelect: () => void; children: React.ReactNode }) {
    return (
        <button
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={onSelect}
            className="flex w-16 shrink-0 flex-col items-center gap-1.5 text-center"
        >
            <span
                className={cn(
                    'bg-navy flex size-14 items-center justify-center overflow-hidden rounded-full border-2 transition-colors',
                    checked ? 'border-gold' : 'border-gold-light/25',
                )}
            >
                {children}
            </span>
            <span className={cn('text-[0.7rem] leading-tight', checked ? 'text-gold-light' : 'text-mist/75')}>{label}</span>
        </button>
    );
}
