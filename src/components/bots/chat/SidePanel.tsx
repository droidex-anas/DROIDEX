import type { ReactNode } from 'react';
import { motion, useIsPresent } from 'framer-motion';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { cn } from '../../ui/cn';

/**
 * The panel beside a chat of messages. Its header is the window strip, so a
 * toggle at its end stays where the chat's was. Docked with the one line a
 * docked panel takes; over the chat when the window is too narrow for both.
 */
export function SidePanel({
  label,
  width,
  overlay,
  header,
  children,
}: {
  label: string;
  width: number;
  overlay: boolean;
  /** What stands in the strip. */
  header: ReactNode;
  children: ReactNode;
}) {
  const still = prefersReducedMotion();
  const leaves = !useIsPresent();
  return (
    <motion.aside
      aria-label={label}
      initial={still ? { opacity: 0, width } : { x: width, width }}
      animate={{ x: 0, opacity: 1, width, transition: still ? TRANSITION.open : SPRING.panel }}
      exit={
        still
          ? { opacity: 0, transition: TRANSITION.close }
          : { x: width, transition: { ...SPRING.panel, stiffness: 520 } }
      }
      // While it leaves, its room is the chat's already, so the chat moves once and with it.
      style={{ marginLeft: leaves ? -width : 0 }}
      className={cn(
        'z-20 flex h-full shrink-0 flex-col overflow-hidden bg-bg',
        overlay
          ? 'absolute inset-y-0 right-0 shadow-lg'
          : // eslint-disable-next-line design-policy/design-tokens -- rules.md: a docked panel beside the transcript takes divider-strong
            'relative border-l border-divider-strong',
      )}
    >
      <header
        data-electron-drag-region
        className="window-strip flex items-center justify-end gap-1 px-2"
      >
        {header}
      </header>
      {children}
    </motion.aside>
  );
}
