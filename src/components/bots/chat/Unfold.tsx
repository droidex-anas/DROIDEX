import type { ReactNode } from 'react';
import { motion, useIsPresent, usePresenceData } from 'framer-motion';
import { TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { cn } from '../../ui/cn';

/**
 * Something in the chat that opens its own room as it comes and closes it as it
 * goes, so what is above it glides. The chat stays at its end meanwhile. With
 * `custom` set on the AnimatePresence, it leaves its room to what took its place.
 */
export function Unfold({
  arriving,
  from = 0,
  className,
  children,
}: {
  /** Came while you were watching; anything already there is just there. */
  arriving: boolean;
  /** The room it opens from. */
  from?: number;
  className?: string;
  children: ReactNode;
}) {
  const still = prefersReducedMotion();
  const present = useIsPresent();
  const givesWay = usePresenceData() === true;
  const move = still ? { duration: 0 } : TRANSITION.move;
  return (
    <motion.div
      initial={arriving && !still ? { height: from, overflowY: 'clip' } : false}
      animate={{ height: 'auto', transition: move, transitionEnd: { overflowY: 'visible' } }}
      exit={
        givesWay
          ? { opacity: 0, transition: TRANSITION.quick }
          : { height: 0, opacity: 0, overflowY: 'clip', transition: move }
      }
      // Animated, it would still push the other down for one frame.
      className={cn('w-full', !present && givesWay && 'absolute')}
    >
      {/* Inside, since a box never gets shorter than its own padding. */}
      <div className={cn('flex w-full flex-col', className)}>{children}</div>
    </motion.div>
  );
}
