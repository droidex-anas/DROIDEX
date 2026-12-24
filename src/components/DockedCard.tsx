import { motion, useIsPresent, useReducedMotion } from 'framer-motion';
import type { ReactNode } from 'react';
import { inlineCardMotion } from './inlineCardMotion';

/** The surface of a card docked above the composer while the chat waits on the
    user. One on its way out takes no more clicks, so a double click never
    answers the request that follows it. */
export function DockedCard({ children }: { children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  const present = useIsPresent();
  return (
    <motion.div
      inert={!present}
      {...inlineCardMotion(reduceMotion)}
      className="mb-2.5 overflow-hidden rounded-lg bg-surface shadow-sm"
    >
      {children}
    </motion.div>
  );
}
