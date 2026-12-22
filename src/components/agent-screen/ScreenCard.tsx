import { useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { TRANSITION } from '../../lib/motion';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { RowCaret } from '../ui/Row';

/**
 * What an agent worked in outside its files, as one card in the transcript:
 * its name, what the agent is doing there, and a small live screen. The screen
 * is open while the agent works and folds once it is done; the reader's own
 * choice stands from then on. A folded screen is not drawn or streamed.
 */
export function ScreenCard({
  title,
  detail,
  doing,
  working,
  actions,
  screen,
}: {
  title: string;
  /** The second line, when the agent is between steps. */
  detail: ReactNode;
  /** The step in flight, which takes the second line. */
  doing: string | null;
  working: boolean;
  actions?: ReactNode;
  /** Absent where there is nothing live to show. */
  screen?: ReactNode;
}) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const reducedMotion = useReducedMotion();
  const open = choice ?? working;
  return (
    <Card elevation="flat" className="my-1.5 w-chat-card max-w-full">
      <div className="flex items-center gap-1 py-2.5 pl-3.5 pr-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-body-strong text-primary">{title}</div>
          <div className="mt-0.5 flex items-center text-label text-muted">
            {doing ? <span className="shimmer-text truncate">{doing}</span> : detail}
          </div>
        </div>
        {actions}
        {screen && (
          <Button
            variant="ghost"
            size="sm"
            shape="round"
            icon={<RowCaret open={open} />}
            aria-label={open ? 'Hide screen' : 'Show screen'}
            aria-expanded={open}
            onClick={() => {
              setChoice(!open);
            }}
          />
        )}
      </div>
      <AnimatePresence initial={false}>
        {screen && open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={reducedMotion ? { duration: 0 } : TRANSITION.move}
            className="overflow-hidden"
          >
            <div className="px-2 pb-2">
              <div className="relative aspect-browser overflow-hidden rounded-lg bg-elevated">
                {screen}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Card>
  );
}

/** What a screen says while it has no picture. */
export function ScreenNotice({ icon, children }: { icon: ReactNode; children: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted">
      {icon}
      <span className="text-caption">{children}</span>
    </div>
  );
}
