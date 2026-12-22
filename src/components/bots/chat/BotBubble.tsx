import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { SPRING, prefersReducedMotion } from '../../../lib/motion';
import { cn } from '../../ui/cn';
import { BubbleActions, TapbackBadges } from './BubbleActions';
import { formatTime } from './chatTime';
import type { ChatItem } from './types';

export type Sender = 'bot' | 'you';

const FILL: Record<Sender, { bubble: string; tail: string }> = {
  bot: { bubble: 'bg-elevated text-primary', tail: 'fill-elevated' },
  you: { bubble: 'bg-text text-bg', tail: 'fill-text' },
};

/**
 * The Messages tail: it curls out of the bubble's bottom corner on the sender's
 * side. Drawn in the bubble's own fill, overlapping the tight corner it sits on.
 */
function Tail({ from }: { from: Sender }) {
  return (
    <svg
      viewBox="0 0 12 16"
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute bottom-0 h-4 w-3',
        FILL[from].tail,
        from === 'bot' ? '-left-1.5' : '-right-1.5 -scale-x-100',
      )}
    >
      <path d="M6 0V8C6 12.4 3.6 15.2 0 16C4.4 16 8.8 15 12 12.5V0Z" />
    </svg>
  );
}

interface BubbleShellProps {
  from: Sender;
  /** First in a run from the same sender: its top corner on the sender's side stays round. */
  first: boolean;
  /** Last in a run: it carries the tail. */
  last: boolean;
  /** Arrived while you were watching, so it rises in; anything already there stays still. */
  arriving: boolean;
  className?: string;
  children: ReactNode;
}

/** A message bubble's shape: round outside, tight where it joins its neighbours, tailed at the end of a run. */
export function BubbleShell({
  from,
  first,
  last,
  arriving,
  className,
  children,
}: BubbleShellProps) {
  const joined =
    from === 'bot'
      ? cn('rounded-bl-sm', !first && 'rounded-tl-sm')
      : cn('rounded-br-sm', !first && 'rounded-tr-sm');
  const still = !arriving || prefersReducedMotion();
  return (
    <motion.div
      initial={still ? false : { opacity: 0, y: 8, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SPRING.press}
      style={{ transformOrigin: from === 'bot' ? 'bottom left' : 'bottom right' }}
      className={cn('relative min-w-0 rounded-xl', FILL[from].bubble, joined, className)}
    >
      {children}
      {last && <Tail from={from} />}
    </motion.div>
  );
}

/**
 * One bubble in its row: its reactions on its corner, and React, Reply and its
 * time fading in beside it on hover. Double-clicking the bubble reacts too.
 */
export function BubbleRow({
  item,
  from,
  wide,
  children,
}: {
  item: ChatItem;
  from: Sender;
  /** A card, which keeps its own width instead of a bubble's share. */
  wide: boolean;
  children: ReactNode;
}) {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false);
  const reacted = Boolean(item.tapbacks?.length);

  const onDoubleClick = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('button')) return;
    window.getSelection()?.removeAllRanges();
    setPicking(true);
  };

  return (
    <div
      data-item-id={item.id}
      className={cn(
        'group flex w-full items-center gap-1',
        from === 'you' && 'flex-row-reverse',
        reacted && 'pt-3',
        // A card gets air on both sides, but stays level with the face at the end of a run.
        wide && 'my-1.5 last:mb-0',
      )}
    >
      <div
        ref={bubbleRef}
        onDoubleClick={onDoubleClick}
        className={cn(
          'relative flex min-w-0',
          wide ? 'bot-work' : 'bot-bubble',
          from === 'you' && 'justify-end',
        )}
      >
        {children}
        <TapbackBadges item={item} from={from} />
      </div>
      <BubbleActions
        item={item}
        from={from}
        bubbleRef={bubbleRef}
        picking={picking}
        onPicking={setPicking}
      />
      <time
        dateTime={new Date(item.at).toISOString()}
        className="bot-time shrink-0 select-none px-1 text-caption tabular-nums text-muted opacity-0 transition-opacity duration-quick ease-out group-hover:opacity-100"
      >
        {formatTime(item.at)}
      </time>
    </div>
  );
}

export function TextBubble({
  text,
  ...shell
}: Omit<BubbleShellProps, 'children'> & { text: string }) {
  return (
    <BubbleShell {...shell} className="px-3.5 py-2">
      <p className="whitespace-pre-wrap break-words text-prose">{text}</p>
    </BubbleShell>
  );
}

/** "Delivered", then "Read 2:03 PM" once the bot has read it, under your latest message. */
export function Receipt({ readAt }: { readAt: number | null }) {
  return (
    <motion.p
      key={readAt === null ? 'delivered' : 'read'}
      initial={{ opacity: 0, filter: 'blur(2px)' }}
      animate={{ opacity: 1, filter: 'blur(0px)' }}
      transition={{ duration: 0.18, ease: 'easeInOut' }}
      className="mt-1 select-none self-end text-caption text-muted"
    >
      {readAt === null ? (
        'Delivered'
      ) : (
        <>
          <span className="text-secondary">Read</span> {formatTime(readAt)}
        </>
      )}
    </motion.p>
  );
}
