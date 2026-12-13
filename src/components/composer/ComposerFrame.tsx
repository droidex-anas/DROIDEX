import { motion, useReducedMotion } from 'framer-motion';
import type { CSSProperties, ReactNode } from 'react';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { SPRING } from '../../lib/motion';

/**
 * The composer's outer box. A new chat's composer stands in the middle of its
 * home; the first send carries it to the foot of its column, and a send that
 * fails carries it back, as one travel rather than a jump (spec §4). Only that
 * change is measured, so typing never reads layout. Under reduced motion, and
 * on a phone, which keeps to compositor-only motion, it is a plain box.
 */
export function ComposerFrame({
  centered,
  className,
  style,
  children,
}: {
  centered: boolean;
  className: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  const { phone } = useViewportLayout();
  if (reduceMotion || phone)
    return (
      <div className={className} style={style}>
        {children}
      </div>
    );
  return (
    <motion.div
      layout="position"
      layoutDependency={centered}
      transition={SPRING.panel}
      className={className}
      style={style}
    >
      {children}
    </motion.div>
  );
}
