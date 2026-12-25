import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import { TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { cn } from '../../ui/cn';

/**
 * Something in the chat that opens its own room as it comes and closes it as it
 * goes, so what is above it glides. The chat stays at its end meanwhile.
 */
export function Unfold({
  arriving,
  after = 0,
  className,
  children,
}: {
  /** Came while you were watching; anything already there is just there. */
  arriving: boolean;
  /** Seconds it waits for what it belongs to, before it comes. */
  after?: number;
  className?: string;
  children: ReactNode;
}) {
  const still = prefersReducedMotion();
  const move = still ? { duration: 0 } : TRANSITION.move;
  return (
    <motion.div
      initial={arriving && !still ? { height: 0, overflowY: 'clip' } : false}
      animate={{
        height: 'auto',
        transition: { ...move, delay: after },
        transitionEnd: { overflowY: 'visible' },
      }}
      exit={{ height: 0, opacity: 0, overflowY: 'clip', transition: move }}
      className="w-full"
    >
      {/* Inside, since a box never gets shorter than its own padding. */}
      <div className={cn('flex w-full flex-col', className)}>{children}</div>
    </motion.div>
  );
}
