import { AnimatePresence, motion } from 'framer-motion';
import type { ReactNode } from 'react';
import { Check } from '@droidex/icons';
import { cn } from '../../components/ui/cn';
import { TRANSITION } from '../../lib/motion';

const HIDDEN = { opacity: 0, filter: 'blur(2px)' };
const SHOWN = { opacity: 1, filter: 'blur(0px)' };

/**
 * Confirms that something landed: the content gives way to a check and comes
 * back (feel.md "Copied"). The content keeps its box, so nothing around it moves.
 */
export function CheckSwap({
  swapped,
  checkClassName,
  children,
}: {
  swapped: boolean;
  /** The check's size, to match the content it stands in for. */
  checkClassName: string;
  children: ReactNode;
}) {
  return (
    <span className="relative inline-grid place-items-center">
      <motion.span
        className="inline-flex"
        initial={false}
        animate={swapped ? HIDDEN : SHOWN}
        transition={TRANSITION.quick}
      >
        {children}
      </motion.span>
      <AnimatePresence>
        {swapped && (
          <motion.span
            className="absolute inline-flex"
            initial={HIDDEN}
            animate={SHOWN}
            exit={HIDDEN}
            transition={TRANSITION.quick}
          >
            <Check className={cn('shrink-0', checkClassName)} aria-hidden="true" />
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}
