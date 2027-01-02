import type { ReactNode, Ref } from 'react';
import { motion } from 'framer-motion';
import { TRANSITION } from '../../lib/motion';

/**
 * A row of a Card that folds in as it comes and out as it goes, so the rows below it
 * travel instead of jumping. Put it in an AnimatePresence.
 */
export function FoldingRow({ ref, children }: { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <motion.div
      ref={ref}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={TRANSITION.move}
      className="overflow-hidden"
    >
      {children}
    </motion.div>
  );
}
