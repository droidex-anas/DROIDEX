import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { useTeammates } from '../../../features/teammates/client';
import { SPRING, prefersReducedMotion } from '../../../lib/motion';
import { Markdown } from '../../Markdown';
import { linkMentions } from '../../transcript/TeammateMention';
import { cn } from '../../ui/cn';
import { BubbleActions, TapbackBadge, type BubbleTools } from './BubbleActions';
import { formatTime } from './chatTime';

export type Sender = 'bot' | 'you';

const FILL: Record<Sender, { bubble: string; tail: string }> = {
  bot: { bubble: 'bg-elevated text-primary', tail: 'fill-elevated' },
  you: {
    bubble: 'bot-accent-fill transition-colors duration-quick',
    tail: 'bot-accent-tail transition-colors duration-quick',
  },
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
  const still = !arriving || prefersReducedMotion();
  return (
    <motion.div
      initial={still ? false : { opacity: 0, y: 8, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SPRING.press}
      style={{ transformOrigin: from === 'bot' ? 'bottom left' : 'bottom right' }}
      data-from={from}
      data-joined={!first || undefined}
      className={cn('bot-bubble-shape relative min-w-0', FILL[from].bubble, className)}
    >
      {children}
      {last && <Tail from={from} />}
    </motion.div>
  );
}

/**
 * One bubble in its row: its reaction on its corner, and what you can do with
 * it and its time fading in beside it on hover. Double-clicking it reacts too.
 */
export function BubbleRow({
  id,
  at,
  from,
  wide = false,
  reaction,
  tools = {},
  children,
}: {
  id: string;
  at: number;
  from: Sender;
  /** A card, which keeps its own width instead of a bubble's share. */
  wide?: boolean;
  reaction?: string;
  tools?: BubbleTools;
  children: ReactNode;
}) {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false);

  const onDoubleClick = (event: MouseEvent) => {
    if (!tools.react) return;
    if (event.target instanceof Element && event.target.closest('button, a')) return;
    window.getSelection()?.removeAllRanges();
    setPicking(true);
  };

  return (
    <div
      data-item-id={id}
      className={cn(
        'bot-row group flex w-full items-center gap-1',
        from === 'you' && 'flex-row-reverse',
        reaction && 'pt-3',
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
        <TapbackBadge reaction={reaction} from={from} />
      </div>
      <div className="flex shrink-0 items-center self-stretch">
        {/* Beside a text taller than the chat, they stay where you can see them. */}
        <div
          className={cn(
            'sticky bottom-6 top-36 flex items-center gap-1',
            from === 'you' && 'flex-row-reverse',
          )}
        >
          <BubbleActions
            tools={tools}
            from={from}
            bubbleRef={bubbleRef}
            picking={picking}
            onPicking={setPicking}
          />
          <time
            dateTime={new Date(at).toISOString()}
            className="bot-time shrink-0 select-none px-1 text-caption tabular-nums text-muted opacity-0 transition-opacity duration-quick ease-out group-hover:opacity-100"
          >
            {formatTime(at)}
          </time>
        </div>
      </div>
    </div>
  );
}

/** Your words, as the field showed them. */
export function TextBubble({
  text,
  ...shell
}: Omit<BubbleShellProps, 'children' | 'from'> & { text: string }) {
  const teammates = useTeammates((all) => all.teammates);
  const ids = new Map(teammates.map(({ name, id }) => [name, id]));
  return (
    <BubbleShell {...shell} from="you" className="bot-prose px-3.5 py-2">
      <Markdown authored>
        {linkMentions(text, [...ids.keys()], (name) => ids.get(name) ?? name)}
      </Markdown>
    </BubbleShell>
  );
}

/** What the bot wrote: it may use links, lists and code. */
export function BotTextBubble({
  text,
  ...shell
}: Omit<BubbleShellProps, 'children' | 'from'> & { text: string }) {
  return (
    <BubbleShell {...shell} from="bot" className="bot-prose px-3.5 py-2">
      <Markdown allowGeneratedContent={false}>{text}</Markdown>
    </BubbleShell>
  );
}
