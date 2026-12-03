import { cn } from '@/lib/utils';
import type { ReactNode } from 'react';

/**
 * Navy ground with the royal glow from above and the faint gold dot grid.
 * Clipped rather than hidden: overflow hidden would stop the sticky headers inside
 * (gallery toolbar, control room tabs) from sticking. Older browsers fall back to hidden.
 */
export function RoyalBackground({ children, className }: { children?: ReactNode; className?: string }) {
    return (
        <div className={cn('bg-royal-chapel relative isolate min-h-dvh overflow-hidden supports-[overflow:clip]:overflow-clip', className)}>
            {children}
        </div>
    );
}
