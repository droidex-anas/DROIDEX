import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { EASE_SMOOTH_OUT, prefersReducedMotion } from '../../../lib/motion';
import { cn } from '../../ui/cn';

/** What is happening right now, in one line. Each new step rolls in over the last. */
export function StepText({
  text,
  live,
  className,
  children = text,
}: {
  text: string;
  /** Still going, so the words shimmer. */
  live: boolean;
  className?: string;
  /** The words as they are set, when not plainly. */
  children?: ReactNode;
}) {
  const roll = prefersReducedMotion() ? 0 : 6;
  return (
    <span className={cn('relative block min-w-0 overflow-hidden', className)}>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={text}
          initial={{ opacity: 0, y: roll }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -roll }}
          transition={{ duration: 0.22, ease: EASE_SMOOTH_OUT }}
          className={cn('block truncate', live && 'bot-step shimmer-text')}
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
