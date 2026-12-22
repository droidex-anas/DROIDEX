import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowDown } from '@droidex/icons';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { ScrollEdgeFade } from '../../ui/ScrollEdgeFade';
import { useScrolling } from '../../ui/useScrolling';
import { BotAvatar } from '../BotAvatar';
import { BubbleRow, Receipt, TextBubble, type Sender } from './BotBubble';
import { BOT_ID, excerpt, type BotChatState } from './chatStore';
import { ChoiceBlock } from './ChoiceBlock';
import { FileCard } from './MessageBlocks';
import { dayName, formatTime } from './chatTime';
import { revealItem } from './revealItem';
import { TypingBubble } from './TypingBubble';
import { WorkCard, isWork } from './WorkCard';
import type { ChatItem } from './types';

/** A gap this long between two messages gets a time header, as in Messages. */
const GAP_FOR_TIME_MS = 30 * 60 * 1000;
/** Within this of the bottom, the chat stays pinned there as messages arrive. */
const PIN_SLACK_PX = 24;

type Entry = { kind: 'item'; item: ChatItem } | { kind: 'typing' };

interface Run {
  from: Sender;
  entries: Entry[];
  /** "Today 7:48" above the run, when time passed before it. */
  header: string | null;
}

const senderOf = (entry: Entry): Sender =>
  entry.kind === 'item' && entry.item.kind === 'text' && entry.item.from === 'you' ? 'you' : 'bot';

function timeHeader(at: number, now: number): string {
  return `${dayName(at, now)} ${formatTime(at)}`;
}

function toRuns(items: ChatItem[], typing: boolean): Run[] {
  const entries: Entry[] = items.map((item) => ({ kind: 'item', item }));
  if (typing) entries.push({ kind: 'typing' });
  const now = Date.now();
  const runs: Run[] = [];
  let previousAt: number | null = null;
  for (const entry of entries) {
    const at = entry.kind === 'item' ? entry.item.at : null;
    const header =
      at !== null && (previousAt === null || at - previousAt >= GAP_FOR_TIME_MS)
        ? timeHeader(at, now)
        : null;
    if (at !== null) previousAt = at;
    const from = senderOf(entry);
    const run = runs.at(-1);
    if (run?.from === from && header === null) run.entries.push(entry);
    else runs.push({ from, entries: [entry], header });
  }
  return runs;
}

/** The thread, read like a Messages conversation: runs of bubbles, the bot's face beside its latest. */
export function BotThread({ chat }: { chat: BotChatState }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [farFromBottom, setFarFromBottom] = useState(false);
  // Whatever is already here when the chat opens stays still; only new messages rise in.
  const [seen] = useState(() => new Set(chat.items.map((item) => item.id)));
  useScrolling(scrollRef);

  const runs = toRuns(chat.items, chat.typing);
  const lastYou = chat.items.findLast((item) => item.kind === 'text' && item.from === 'you');
  // Only the newest open question takes the number keys, so one press answers one question.
  const answering = chat.items.findLast((item) => item.kind === 'choice' && item.picked === null);

  const count = useRef(chat.items.length);
  useLayoutEffect(() => {
    // Sending always brings you back down to your message, as in Messages.
    const grew = chat.items.length > count.current;
    count.current = chat.items.length;
    if (grew && chat.items.at(-1) === lastYou) pinned.current = true;
    const scroller = scrollRef.current;
    if (!scroller || !pinned.current) return;
    scroller.scrollTo({
      top: scroller.scrollHeight,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [chat.items, chat.typing, lastYou]);

  // The pin also holds when the view changes size: a taller composer, or the panel
  // docking beside the chat and rewrapping it.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(scroller);
    // A card opening or growing at the end of the chat stays in view too.
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    return () => {
      observer.disconnect();
    };
  }, []);

  // Only scrolling up releases the pin; the chat's own smooth scroll down never does.
  const lastTop = useRef(0);
  const onScroll = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (scroller.scrollTop < lastTop.current - 1) pinned.current = false;
    if (distance < PIN_SLACK_PX) pinned.current = true;
    lastTop.current = scroller.scrollTop;
    setFarFromBottom(distance > scroller.clientHeight);
  };

  const jumpToLatest = () => {
    pinned.current = true;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="scrollbar-while-scrolling h-full overflow-y-auto overscroll-contain"
      >
        {/* Re-centres with a glide when the panel opens or closes beside it. */}
        <motion.div
          layout="position"
          layoutDependency={chat.panel.open}
          transition={SPRING.panel}
          className="bot-measure flex flex-col gap-4 pb-6 pt-28"
        >
          {runs.map((run, index) => (
            <RunView
              key={
                run.entries[0]?.kind === 'item' ? run.entries[0].item.id : `typing-${String(index)}`
              }
              run={run}
              latest={index === runs.length - 1}
              chat={chat}
              seen={seen}
              answering={answering?.id}
              receipt={
                run.from === 'you' &&
                run.entries.some((entry) => entry.kind === 'item' && entry.item === lastYou) ? (
                  <Receipt readAt={chat.readAt} />
                ) : null
              }
            />
          ))}
        </motion.div>
      </div>
      <ScrollEdgeFade scrollRef={scrollRef} color="var(--bg)" size="0.75rem" />
      <AnimatePresence>
        {farFromBottom && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0, transition: TRANSITION.open }}
            exit={{ opacity: 0, transition: TRANSITION.close }}
            className="absolute bottom-3 left-1/2 -translate-x-1/2"
          >
            <Button
              variant="secondary"
              shape="round"
              icon={ArrowDown}
              aria-label="Jump to latest"
              className="shadow-lg"
              onClick={jumpToLatest}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function RunView({
  run,
  latest,
  chat,
  seen,
  answering,
  receipt,
}: {
  run: Run;
  latest: boolean;
  chat: BotChatState;
  seen: Set<string>;
  answering: string | undefined;
  receipt: ReactNode;
}) {
  const bubbles = run.entries.map((entry, index) => {
    const first = index === 0;
    const last = index === run.entries.length - 1;
    if (entry.kind === 'typing') return <TypingBubble key="typing" first={first} />;
    const { item } = entry;
    const arriving = !seen.has(item.id);
    const original = item.replyTo && chat.items.find((candidate) => candidate.id === item.replyTo);
    return (
      <Fragment key={item.id}>
        {original && <ReplyQuote original={original} />}
        <BubbleRow item={item} from={run.from} wide={isWork(item)}>
          <ItemBubble
            chat={chat}
            item={item}
            from={run.from}
            first={first}
            last={last}
            arriving={arriving}
            answering={item.id === answering}
          />
        </BubbleRow>
      </Fragment>
    );
  });

  return (
    <section>
      {run.header && (
        <p className="mb-4 select-none text-center text-caption text-muted">{run.header}</p>
      )}
      {run.from === 'you' ? (
        <div className="flex flex-col items-end gap-0.5">
          {bubbles}
          {receipt}
        </div>
      ) : (
        <div className="flex items-end gap-2.5">
          <span className="mb-px flex w-7 shrink-0 justify-center">
            <BotAvatar
              look={chat.look}
              mood={latest ? chat.mood : 'idle'}
              size={28}
              badge={false}
              botId={latest ? BOT_ID : undefined}
              talking={latest && chat.typing}
              followPointer={latest}
            />
          </span>
          <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">{bubbles}</div>
        </div>
      )}
    </section>
  );
}

/** The message a text replies to, quoted small and faded above it; pressing it shows the original. */
function ReplyQuote({ original }: { original: ChatItem }) {
  return (
    <button
      type="button"
      onClick={() => {
        revealItem(original.id);
      }}
      className="mt-1 max-w-bubble rounded-xl bg-elevated px-3 py-1.5 text-left text-body text-secondary opacity-70 transition-opacity duration-quick ease-out hover:opacity-100"
    >
      <span className="line-clamp-2">{excerpt(original)}</span>
    </button>
  );
}

function ItemBubble({
  chat,
  item,
  answering,
  ...shell
}: {
  chat: BotChatState;
  item: ChatItem;
  from: Sender;
  first: boolean;
  last: boolean;
  arriving: boolean;
  answering: boolean;
}) {
  const placement = { first: shell.first, last: shell.last, arriving: shell.arriving };
  switch (item.kind) {
    case 'text':
      return <TextBubble {...shell} text={item.text} />;
    case 'choice':
      return <ChoiceBlock item={item} answering={answering} {...placement} />;
    case 'file':
      return <FileCard item={item} {...placement} />;
    default:
      return <WorkCard item={item} chat={chat} arriving={shell.arriving} />;
  }
}
