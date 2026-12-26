import { lazy, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CornerDownLeft, Maximize, SmilePlus, Undo } from '@droidex/icons';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { LazyBoundary } from '../../ui/LazyBoundary';
import { Popover } from '../../ui/Popover';
import { Tooltip } from '../../ui/Tooltip';
import { cn } from '../../ui/cn';
import { EMOJI_PICKER_SIZE } from '../emoji/pickerSize';
import type { Sender } from './BotBubble';

// The whole emoji list loads once you ask for more than the usual six.
const EmojiPicker = lazy(() => import('../emoji/EmojiPicker'));

/** The reactions a press away, as in Messages. Every other emoji is behind the last button. */
const TAPBACK_NAMES: Record<string, string> = {
  '❤️': 'Love',
  '👍': 'Like',
  '👎': 'Dislike',
  '😂': 'Laugh',
  '‼️': 'Emphasize',
  '❓': 'Question',
};

/** What you can do with a message; what is left out is not offered. */
export interface BubbleTools {
  /** Your reaction now, and changing it; null takes it back. */
  react?: { current: string | undefined; onReact: (reaction: string | null) => void };
  onReply?: () => void;
  /** Opens a text of some length to read. */
  onOpen?: () => void;
  /** While it has not been read yet. */
  onUnsend?: () => void;
}

/**
 * React, Reply, Open and Undo send, beside a bubble while you hover it, as in
 * Dots, and always where nothing hovers.
 * React opens the Messages reaction bar over the bubble; double-clicking the
 * bubble does too. The bar's last button turns it into the whole emoji list.
 */
export function BubbleActions({
  tools,
  from,
  bubbleRef,
  picking,
  onPicking,
}: {
  tools: BubbleTools;
  from: Sender;
  bubbleRef: RefObject<HTMLElement | null>;
  picking: boolean;
  onPicking: (open: boolean) => void;
}) {
  const reactButton = useRef<HTMLButtonElement>(null);
  const { react, onReply, onOpen, onUnsend } = tools;
  // Each opening starts on the bar, and keeps what it showed while it fades out.
  const [opening, setOpening] = useState({ picking, every: false });
  if (opening.picking !== picking) setOpening({ picking, every: picking ? false : opening.every });
  const close = () => {
    onPicking(false);
  };
  const pick = (reaction: string) => {
    react?.onReact(reaction === react.current ? null : reaction);
    close();
  };

  return (
    <div
      className={cn(
        'bot-actions flex shrink-0 items-center transition-opacity duration-quick ease-out group-hover:opacity-100 has-[:focus-visible]:opacity-100',
        from === 'you' && 'flex-row-reverse',
        !picking && 'can-hover:opacity-0',
      )}
    >
      {react && (
        <Tooltip label="React">
          <Button
            ref={reactButton}
            variant="ghost"
            size="sm"
            shape="round"
            icon={SmilePlus}
            aria-label="React"
            className="touch-target"
            aria-haspopup="dialog"
            aria-expanded={picking}
            onClick={() => {
              onPicking(!picking);
            }}
          />
        </Tooltip>
      )}
      {onReply && (
        <Tooltip label="Reply">
          <Button
            variant="ghost"
            size="sm"
            shape="round"
            icon={CornerDownLeft}
            aria-label="Reply"
            className="touch-target"
            onClick={onReply}
          />
        </Tooltip>
      )}
      {onOpen && (
        <Tooltip label="Open">
          <Button
            variant="ghost"
            size="sm"
            shape="round"
            icon={Maximize}
            aria-label="Open"
            className="touch-target"
            onClick={onOpen}
          />
        </Tooltip>
      )}
      {onUnsend && (
        <Tooltip label="Undo send">
          <Button
            variant="ghost"
            size="sm"
            shape="round"
            icon={Undo}
            aria-label="Undo send"
            className="touch-target"
            onClick={onUnsend}
          />
        </Tooltip>
      )}
      {react && (
        <Popover
          // The list is taller than the bar, so it finds its own side to open on.
          key={opening.every ? 'every' : 'usual'}
          open={picking}
          onClose={close}
          anchorRef={reactButton}
          alignRef={bubbleRef}
          label="React"
          placement={from === 'bot' ? 'top-start' : 'top-end'}
          className={opening.every ? undefined : 'rounded-full'}
        >
          {opening.every ? (
            <LazyBoundary
              loading={<div style={EMOJI_PICKER_SIZE} />}
              error={
                <p className="px-4 py-3 text-caption text-muted">
                  The emoji could not load. Reload the window to try again.
                </p>
              }
            >
              <EmojiPicker onPick={pick} />
            </LazyBoundary>
          ) : (
            <TapbackBar
              current={react.current}
              onPick={pick}
              onMore={() => {
                setOpening({ picking, every: true });
              }}
            />
          )}
        </Popover>
      )}
    </div>
  );
}

function TapbackBar({
  current,
  onPick,
  onMore,
}: {
  current: string | undefined;
  onPick: (reaction: string) => void;
  onMore: () => void;
}) {
  const usual = Object.keys(TAPBACK_NAMES);
  // One you picked from the whole list joins the bar, so you can take it back there.
  const offered = current && !usual.includes(current) ? [...usual, current] : usual;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const from = buttons.findIndex((button) => button === document.activeElement);
    buttons.at((from + step) % buttons.length)?.focus();
  };

  return (
    <div role="group" aria-label="Reactions" onKeyDown={onKeyDown} className="flex gap-1 p-1">
      {offered.map((tapback) => (
        <button
          key={tapback}
          type="button"
          aria-label={TAPBACK_NAMES[tapback] ?? tapback}
          aria-pressed={current === tapback}
          onClick={() => {
            onPick(tapback);
          }}
          className={cn(
            'flex size-control-md items-center justify-center rounded-full text-prose transition duration-quick ease-out hover:bg-active active:scale-90',
            current === tapback && 'bg-active',
          )}
        >
          {tapback}
        </button>
      ))}
      <button
        type="button"
        aria-label="More emoji"
        onClick={onMore}
        className="flex size-control-md items-center justify-center rounded-full text-muted transition duration-quick ease-out hover:bg-active hover:text-primary active:scale-90"
      >
        <SmilePlus className="size-icon-md" />
      </button>
    </div>
  );
}

/**
 * The reaction left on a bubble by whoever did not send it, pinned to its top
 * corner and cut out of the page like Messages. Grey for both of you: 👀 is
 * white on a bubble's own white, and 🖤 is black on its black.
 */
export function TapbackBadge({ reaction, from }: { reaction: string | undefined; from: Sender }) {
  const still = prefersReducedMotion();
  const yours = from === 'bot';
  return (
    <div className={cn('pointer-events-none absolute -top-3.5', yours ? '-right-3' : '-left-3')}>
      <AnimatePresence initial={false}>
        {reaction && (
          <motion.span
            key={reaction}
            role="img"
            aria-label={`${yours ? 'You' : 'It'} reacted ${TAPBACK_NAMES[reaction] ?? reaction}`}
            style={{ boxShadow: '0 0 0 2px var(--bg)' }}
            initial={still ? { opacity: 0 } : { opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1, transition: still ? TRANSITION.quick : SPRING.press }}
            exit={{ opacity: 0, scale: still ? 1 : 0.8, transition: TRANSITION.close }}
            className="bot-tapback flex size-control-sm items-center justify-center rounded-full text-body"
          >
            {reaction}
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}
