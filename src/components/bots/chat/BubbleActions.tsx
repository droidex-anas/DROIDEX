import { useRef, type KeyboardEvent, type RefObject } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CornerDownLeft, SmilePlus } from '@droidex/icons';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { Popover } from '../../ui/Popover';
import { Tooltip } from '../../ui/Tooltip';
import { cn } from '../../ui/cn';
import type { Sender } from './BotBubble';
import { reactTo, startReply } from './chatStore';
import { TAPBACKS, type ChatItem, type Tapback } from './types';

const TAPBACK_NAMES: Record<Tapback, string> = {
  '❤️': 'Love',
  '👍': 'Like',
  '👎': 'Dislike',
  '😂': 'Laugh',
  '‼️': 'Emphasize',
  '❓': 'Question',
};

/**
 * React and Reply, beside a bubble while you hover it, as in Dots. React opens
 * the Messages reaction bar over the bubble; double-clicking the bubble does too.
 */
export function BubbleActions({
  item,
  from,
  bubbleRef,
  picking,
  onPicking,
}: {
  item: ChatItem;
  from: Sender;
  bubbleRef: RefObject<HTMLElement | null>;
  picking: boolean;
  onPicking: (open: boolean) => void;
}) {
  const reactButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    onPicking(false);
  };

  return (
    <div
      className={cn(
        'flex shrink-0 items-center opacity-0 transition-opacity duration-quick ease-out focus-within:opacity-100 group-hover:opacity-100',
        from === 'you' && 'flex-row-reverse',
        picking && 'opacity-100',
      )}
    >
      <Tooltip label="React">
        <Button
          ref={reactButton}
          variant="ghost"
          size="sm"
          shape="round"
          icon={SmilePlus}
          aria-label="React"
          aria-haspopup="dialog"
          aria-expanded={picking}
          onClick={() => {
            onPicking(!picking);
          }}
        />
      </Tooltip>
      <Tooltip label="Reply">
        <Button
          variant="ghost"
          size="sm"
          shape="round"
          icon={CornerDownLeft}
          aria-label="Reply"
          onClick={() => {
            startReply(item.id);
          }}
        />
      </Tooltip>
      <Popover
        open={picking}
        onClose={close}
        anchorRef={reactButton}
        alignRef={bubbleRef}
        label="React"
        placement={from === 'bot' ? 'top-start' : 'top-end'}
        className="rounded-full"
      >
        <TapbackBar
          current={item.tapbacks?.find((left) => left.from === 'you')?.tapback}
          onPick={(tapback) => {
            reactTo(item.id, tapback);
            close();
          }}
        />
      </Popover>
    </div>
  );
}

function TapbackBar({
  current,
  onPick,
}: {
  current: Tapback | undefined;
  onPick: (tapback: Tapback) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const from = buttons.findIndex((button) => button === document.activeElement);
    buttons.at((from + step) % buttons.length)?.focus();
  };

  return (
    <div role="group" aria-label="Reactions" onKeyDown={onKeyDown} className="flex gap-0.5 p-1">
      {TAPBACKS.map((tapback) => (
        <button
          key={tapback}
          type="button"
          aria-label={TAPBACK_NAMES[tapback]}
          aria-pressed={current === tapback}
          onClick={() => {
            onPick(tapback);
          }}
          className={cn(
            'flex size-control-md items-center justify-center rounded-full text-subheading transition duration-quick ease-out hover:bg-active active:scale-90',
            current === tapback && 'bg-active',
          )}
        >
          {tapback}
        </button>
      ))}
    </div>
  );
}

/**
 * The reactions left on a bubble, pinned to its top corner away from the
 * sender, in the reactor's own colour and cut out of the page like Messages.
 */
export function TapbackBadges({ item, from }: { item: ChatItem; from: Sender }) {
  const still = prefersReducedMotion();
  return (
    <div
      className={cn(
        'pointer-events-none absolute -top-3.5 flex -space-x-2',
        from === 'bot' ? '-right-3' : '-left-3 flex-row-reverse space-x-reverse',
      )}
    >
      <AnimatePresence initial={false}>
        {(item.tapbacks ?? []).map(({ from: by, tapback }) => (
          <motion.span
            key={`${by}-${tapback}`}
            role="img"
            aria-label={`${by === 'you' ? 'You' : 'It'} reacted ${TAPBACK_NAMES[tapback]}`}
            style={{ boxShadow: '0 0 0 2px var(--bg)' }}
            initial={still ? { opacity: 0 } : { opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1, transition: still ? TRANSITION.quick : SPRING.press }}
            exit={{ opacity: 0, scale: still ? 1 : 0.8, transition: TRANSITION.close }}
            className={cn(
              'flex size-7 items-center justify-center rounded-full text-body',
              by === 'you' ? 'bg-text' : 'bg-elevated',
            )}
          >
            {tapback}
          </motion.span>
        ))}
      </AnimatePresence>
    </div>
  );
}
