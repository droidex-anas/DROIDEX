import type { CSSProperties, ReactNode } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft } from '@droidex/icons';
import { TRANSITION } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import type { PhoneLayout } from './welcomeLayout';

/**
 * The welcome around the bot on a phone. The words keep their place over its
 * head and the button its place at the bottom; the scene scrolls between them.
 */
export function PhoneStage({
  layout,
  delay,
  title,
  speech,
  scene,
  action,
  onBack,
  busy,
}: {
  layout: PhoneLayout;
  /** How long the words wait for the bot, in seconds. */
  delay: number;
  title: ReactNode;
  speech: ReactNode;
  scene: ReactNode;
  action: ReactNode;
  /** Absent on the first step. */
  onBack: (() => void) | undefined;
  busy: boolean;
}) {
  return (
    <motion.div
      className="bot-welcome-phone"
      data-beside={layout.beside || undefined}
      style={{ '--scene-top': `${String(layout.sceneTop)}px` } as CSSProperties}
      initial={{ opacity: delay > 0 ? 0 : 1 }}
      animate={{ opacity: 1, transition: { duration: 0.3, delay } }}
      exit={{ opacity: 0, transition: TRANSITION.close }}
    >
      <div className="bot-welcome-words">
        {title}
        {speech}
      </div>
      <div className="bot-welcome-under">
        <div className="bot-welcome-changing">{scene}</div>
        <footer data-keyboard-motion="avoid" className="bot-welcome-footer">
          {onBack && (
            <Button
              variant="ghost"
              size="lg"
              icon={ArrowLeft}
              aria-label="Back"
              className="touch-target"
              disabled={busy}
              onClick={onBack}
            />
          )}
          {action}
        </footer>
      </div>
    </motion.div>
  );
}
