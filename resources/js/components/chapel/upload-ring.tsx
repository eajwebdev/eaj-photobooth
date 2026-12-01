import { Check } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';

const RADIUS = 20;
const LENGTH = 2 * Math.PI * RADIUS;

/** A gold ring that fills while a photo is sent, then becomes a checkmark. */
export function UploadRing({ progress, done }: { progress: number; done: boolean }) {
    const reduceMotion = useReducedMotion();

    return (
        <span className="relative flex size-12 items-center justify-center" aria-hidden="true">
            <svg viewBox="0 0 48 48" className="absolute inset-0 -rotate-90">
                <circle cx="24" cy="24" r={RADIUS} fill="none" strokeWidth="2.5" className="stroke-gold-light/20" />
                <circle
                    cx="24"
                    cy="24"
                    r={RADIUS}
                    fill="none"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeDasharray={LENGTH}
                    strokeDashoffset={LENGTH * (1 - (done ? 1 : Math.max(0.04, progress)))}
                    className="stroke-gold ease-chapel transition-[stroke-dashoffset] duration-500"
                />
            </svg>
            {done && (
                <motion.span
                    initial={reduceMotion ? false : { scale: 0.4, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 18 }}
                >
                    <Check className="text-gold-light size-6" strokeWidth={2} />
                </motion.span>
            )}
        </span>
    );
}
