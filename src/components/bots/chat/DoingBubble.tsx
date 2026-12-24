import { useEffect, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Search } from '@droidex/icons';
import { SPRING, TRANSITION } from '../../../lib/motion';
import { BubbleShell } from './BotBubble';
import type { Doing } from './thread';

export const DOING_LABEL: Record<Doing, string> = {
  thinking: 'Thinking',
  searching: 'Looking something up',
  working: 'Working on it',
  typing: 'Typing',
};

const MARK: Record<Doing, ReactNode> = {
  thinking: <Question />,
  searching: <Search className="bot-doing-search size-icon-md" aria-hidden="true" />,
  working: <Three className="bot-doing-bar h-3 w-1 rounded-full bg-secondary" />,
  typing: <Three className="bot-typing-dot size-1.5 rounded-full bg-secondary" />,
};

/** The bot at it, in a bubble where its text will come: one moving mark for what it is doing. */
export function DoingBubble({ doing, first }: { doing: Doing; first: boolean }) {
  const shown = useSteady(doing);
  return (
    <BubbleShell from="bot" first={first} last arriving>
      <span
        role="status"
        aria-label={DOING_LABEL[shown]}
        title={DOING_LABEL[shown]}
        className="flex h-control-md w-11 items-center justify-center text-secondary"
      >
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            key={shown}
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1, transition: SPRING.press }}
            exit={{ opacity: 0, scale: 0.6, transition: TRANSITION.close }}
            className="flex items-center justify-center gap-1"
          >
            {MARK[shown]}
          </motion.span>
        </AnimatePresence>
      </span>
    </BubbleShell>
  );
}

const STEADY_MS = 800;

/**
 * Steps can follow each other in a blink, so a mark changes only for one that
 * lasts. Its words show at once, and what came before them does not come back.
 */
function useSteady(doing: Doing): Doing {
  const [steady, setSteady] = useState(doing);
  if (doing === 'typing' && steady !== doing) setSteady(doing);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSteady(doing);
    }, STEADY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [doing]);
  return steady;
}

function Three({ className }: { className: string }) {
  return [0, 1, 2].map((index) => (
    <span
      key={index}
      className={className}
      style={{ animationDelay: `${String(index * 0.15)}s` }}
    />
  ));
}

/** A question mark that writes itself, then its dot. */
function Question() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="bot-doing-question size-icon-md"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path pathLength={1} d="M5 5.2C5 3.4 6.3 2.2 8 2.2s3 1.2 3 2.8c0 2.2-3 2.4-3 4.8" />
      <circle cx="8" cy="13.4" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}
