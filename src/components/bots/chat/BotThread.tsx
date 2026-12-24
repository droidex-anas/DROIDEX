import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowDown } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { ScrollEdgeFade } from '../../ui/ScrollEdgeFade';
import { useScrolling } from '../../ui/useScrolling';
import { BotAvatar } from '../BotAvatar';
import { useBotStatus } from '../botStatus';
import { modelNameOf, nameOf } from '../botView';
import { attempt } from './act';
import { BotTextBubble, BubbleRow, TextBubble } from './BotBubble';
import type { BubbleTools } from './BubbleActions';
import { BOT_ID, setBotUi } from './botUi';
import { dayName, formatTime } from './chatTime';
import { DecisionItem } from './DecisionItem';
import { JobCard } from './JobCard';
import { SentFiles } from './MessageFiles';
import { NotDelivered, Receipt } from './Receipt';
import { readMessage, takesAnswer, type AsideMessage, type ThreadEntry } from './thread';
import { DoingBubble } from './DoingBubble';

/** A gap this long between two messages gets a time header, as in Messages. */
const GAP_FOR_TIME_MS = 30 * 60 * 1000;
/** Within this of the bottom, the chat stays pinned there as messages arrive. */
const PIN_SLACK_PX = 24;
/** This close to the top, the messages before these are fetched. */
const OLDER_AHEAD_PX = 400;

type Side = 'you' | 'bot' | 'aside';

interface Run {
  side: Side;
  entries: ThreadEntry[];
  /** "Today 7:48" above the run, when time passed before it. */
  header: string | null;
}

const SIDE: Record<ThreadEntry['kind'], Side> = {
  yours: 'you',
  bots: 'bot',
  job: 'bot',
  decision: 'bot',
  doing: 'bot',
  aside: 'aside',
};

function toRuns(entries: readonly ThreadEntry[]): Run[] {
  const now = Date.now();
  const runs: Run[] = [];
  let previousAt: number | null = null;
  for (const entry of entries) {
    const { at } = entry;
    const header =
      at !== null && (previousAt === null || at - previousAt >= GAP_FOR_TIME_MS)
        ? `${dayName(at, now)} ${formatTime(at)}`
        : null;
    if (at !== null) previousAt = at;
    const side = SIDE[entry.kind];
    const run = runs.at(-1);
    if (run?.side === side && header === null) run.entries.push(entry);
    else runs.push({ side, entries: [entry], header });
  }
  return runs;
}

/** The thread, read like a Messages conversation: runs of bubbles, the bot's face beside its latest. */
export function BotThread({
  snapshot,
  entries,
  besidePanel,
}: {
  snapshot: BotSnapshot;
  entries: ThreadEntry[];
  besidePanel: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [farFromBottom, setFarFromBottom] = useState(false);
  // Whatever is already here when the chat opens stays still; only new messages rise in.
  const [openedAt] = useState(() => Date.now());
  useScrolling(scrollRef);
  const loaded = useBot((state) => state.homeLoaded);
  const { met } = useBotStatus();
  const loadOlder = useOlder(scrollRef);

  const runs = toRuns(entries);
  const yours = entries.filter((entry) => entry.kind === 'yours');
  const lastYou = yours.at(-1);
  // As in Messages: "Delivered" under your latest, "Read" under the last one it has taken in.
  const lastRead = yours.findLast(({ message }) => message.delivery === 'delivered');
  const receipts = [lastYou?.id, lastRead?.id];
  // Only the newest open question takes the number keys, so one press answers one question.
  const answering = entries.findLast(
    (entry) => entry.kind === 'decision' && takesAnswer(entry.decision),
  );

  const lastYouId = useRef(lastYou?.id);
  useLayoutEffect(() => {
    // Sending always brings you back down to your message, as in Messages.
    if (lastYou?.id !== lastYouId.current) pinned.current = true;
    lastYouId.current = lastYou?.id;
    const scroller = scrollRef.current;
    if (!scroller || !pinned.current) return;
    scroller.scrollTo({
      top: scroller.scrollHeight,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [entries, lastYou?.id]);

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

  // Only you scrolling up releases the pin. The chat's own scroll goes down, and
  // when it moves up by itself, its content or its view has changed size.
  const lastScroll = useRef({ top: 0, height: 0, view: 0 });
  const onScroll = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const last = lastScroll.current;
    const resized = scroller.scrollHeight !== last.height || scroller.clientHeight !== last.view;
    if (!resized && scroller.scrollTop < last.top - 1) pinned.current = false;
    if (distance < PIN_SLACK_PX) pinned.current = true;
    lastScroll.current = {
      top: scroller.scrollTop,
      height: scroller.scrollHeight,
      view: scroller.clientHeight,
    };
    setFarFromBottom(distance > scroller.clientHeight);
    if (scroller.scrollTop < OLDER_AHEAD_PX && !pinned.current) loadOlder();
  };

  const jumpToLatest = () => {
    pinned.current = true;
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="bot-thread scrollbar-while-scrolling h-full overflow-y-auto overscroll-contain"
      >
        {/* Re-centres with a glide when the panel opens or closes beside it. */}
        <motion.div
          layout="position"
          layoutDependency={besidePanel}
          transition={SPRING.panel}
          className="bot-measure flex flex-col gap-4 pb-6 pt-28"
        >
          {runs.map((run, index) => (
            <RunView
              key={run.entries[0].id}
              run={run}
              latest={index === runs.length - 1}
              snapshot={snapshot}
              openedAt={openedAt}
              answering={answering?.id}
              receipts={receipts}
            />
          ))}
          <Holdup snapshot={snapshot} />
        </motion.div>
      </div>
      <ScrollEdgeFade scrollRef={scrollRef} color="var(--bg)" size="0.75rem" />
      <AnimatePresence>
        {met && loaded && entries.length === 0 && <NothingYet name={nameOf(snapshot)} />}
      </AnimatePresence>
      <AnimatePresence>
        {farFromBottom && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0, transition: TRANSITION.open }}
            exit={{ opacity: 0, transition: TRANSITION.close }}
            className="absolute inset-x-0 bottom-3 mx-auto w-fit"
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

/** Before the first message, which a chat you skipped the setup of starts without. */
function NothingYet({ name }: { name: string }) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      // Late enough that the hello the welcome sends for you comes first.
      animate={{ opacity: 1, transition: { ...TRANSITION.move, delay: 0.6 } }}
      exit={{ opacity: 0, transition: TRANSITION.close }}
      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 pt-28 text-center"
    >
      <p className="text-heading text-primary">What should we start with?</p>
      <p className="max-w-sm text-pretty text-body-lg text-muted">
        Text {name} like you would a teammate. It gets agents on the work and tells you how it went.
      </p>
    </motion.div>
  );
}

/** Fetches the messages before these, and keeps the ones you were reading in place as they land. */
function useOlder(scrollRef: { current: HTMLElement | null }) {
  const firstId = useBot((state) => state.homeMessages.at(0)?.id);
  const cursor = useBot((state) => state.homeNextCursor);
  const loading = useRef(false);
  const height = useRef(0);
  const first = useRef(firstId);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    if (loading.current && first.current !== firstId)
      scroller.scrollTop += scroller.scrollHeight - height.current;
    first.current = firstId;
  }, [scrollRef, firstId]);

  return () => {
    if (!cursor || loading.current) return;
    loading.current = true;
    height.current = scrollRef.current?.scrollHeight ?? 0;
    void attempt(bot.readHome({ before: cursor })).finally(() => {
      loading.current = false;
    });
  };
}

function RunView({
  run,
  latest,
  snapshot,
  openedAt,
  answering,
  receipts,
}: {
  run: Run;
  latest: boolean;
  snapshot: BotSnapshot;
  openedAt: number;
  answering: string | undefined;
  /** Your texts that say how far they got. */
  receipts: readonly (string | undefined)[];
}) {
  const { look, mood } = useBotStatus();
  const now = run.entries.at(-1);
  const typing = now?.kind === 'doing' && now.doing === 'typing';
  const bubbles = run.entries.map((entry, index) => (
    <EntryView
      key={entry.id}
      entry={entry}
      snapshot={snapshot}
      first={index === 0}
      last={index === run.entries.length - 1}
      arriving={entry.at !== null && entry.at > openedAt}
      answering={entry.id === answering}
      receipt={receipts.includes(entry.id)}
    />
  ));

  let body: ReactNode;
  if (run.side === 'aside') body = <div className="flex flex-col gap-2">{bubbles}</div>;
  else if (run.side === 'you')
    body = <div className="flex flex-col items-end gap-0.5">{bubbles}</div>;
  else
    body = (
      <div className="flex items-end gap-2.5">
        <span className="mb-px flex w-7 shrink-0 justify-center">
          <BotAvatar
            look={look}
            mood={latest ? mood : 'idle'}
            size={28}
            badge={false}
            botId={latest ? BOT_ID : undefined}
            talking={latest && typing}
            followPointer={latest}
          />
        </span>
        <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">{bubbles}</div>
      </div>
    );
  return (
    <section>
      {run.header && (
        <p className="mb-4 select-none text-center text-caption text-muted">{run.header}</p>
      )}
      {body}
    </section>
  );
}

function EntryView({
  entry,
  snapshot,
  answering,
  receipt,
  ...placement
}: {
  entry: ThreadEntry;
  snapshot: BotSnapshot;
  first: boolean;
  last: boolean;
  arriving: boolean;
  answering: boolean;
  receipt: boolean;
}) {
  switch (entry.kind) {
    case 'doing':
      return <DoingBubble doing={entry.doing} first={placement.first} />;
    case 'aside':
      return <Aside message={entry.message} snapshot={snapshot} />;
    case 'job':
      return (
        <BubbleRow id={entry.id} at={entry.at} from="bot" wide>
          <Card arriving={placement.arriving}>
            <JobCard job={entry.job} snapshot={snapshot} />
          </Card>
        </BubbleRow>
      );
    case 'decision': {
      const item = (
        <DecisionItem
          decision={entry.decision}
          snapshot={snapshot}
          answering={answering}
          {...placement}
        />
      );
      const question = entry.decision.subject.kind === 'user-choice';
      return (
        <BubbleRow id={entry.id} at={entry.at} from="bot" wide={!question}>
          {question ? item : <Card arriving={placement.arriving}>{item}</Card>}
        </BubbleRow>
      );
    }
    case 'yours': {
      const { message, id, at } = entry;
      const { quote, text, files, library } = readMessage(message.text);
      return (
        <>
          {quote && <Quote text={quote} />}
          <BubbleRow
            id={id}
            at={at}
            from="you"
            reaction={message.reaction}
            tools={toolsForYours(id, message.delivery === 'queued')}
          >
            <div className="flex min-w-0 flex-col items-end gap-0.5">
              <SentFiles files={files} library={library} />
              {text && (
                <TextBubble
                  {...placement}
                  first={placement.first && files.length + library.length === 0}
                  text={text}
                />
              )}
            </div>
          </BubbleRow>
          {receipt && <Receipt key={id} message={message} />}
          <NotDelivered message={message} />
        </>
      );
    }
    case 'bots': {
      const { message, id, at } = entry;
      return (
        <BubbleRow
          id={id}
          at={at}
          from="bot"
          reaction={message.reaction}
          tools={{
            onReply: () => {
              setBotUi({ replyTo: id });
            },
            react: {
              current: message.reaction,
              onReact: (reaction) => {
                void attempt(bot.reactToMessage({ messageId: id, reaction }));
              },
            },
          }}
        >
          <BotTextBubble {...placement} text={message.text} />
        </BubbleRow>
      );
    }
  }
}

function toolsForYours(id: string, unread: boolean): BubbleTools {
  return {
    onReply: () => {
      setBotUi({ replyTo: id });
    },
    ...(unread && {
      onUnsend: () => {
        void attempt(bot.withdrawHomeMessage(id));
      },
    }),
  };
}

/** A card in the chat rises in like a bubble does. */
function Card({ arriving, children }: { arriving: boolean; children: ReactNode }) {
  return (
    <motion.div
      initial={arriving && !prefersReducedMotion() ? { opacity: 0, y: 8, scale: 0.98 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SPRING.press}
      style={{ transformOrigin: 'bottom left' }}
      className="w-full"
    >
      {children}
    </motion.div>
  );
}

/** What a text replies to, quoted small and faded above it. */
function Quote({ text }: { text: string }) {
  return (
    <p className="mt-1 line-clamp-2 max-w-bubble rounded-xl bg-elevated px-3 py-1.5 text-body text-secondary opacity-70">
      {text}
    </p>
  );
}

/** A line nobody said: a pause in the work, a new model, a text you took back. */
function Aside({ message, snapshot }: { message: AsideMessage; snapshot: BotSnapshot }) {
  return (
    <p className="mx-auto max-w-bubble select-none text-pretty text-center text-caption text-muted">
      {asideText(message, snapshot)}
    </p>
  );
}

function asideText(message: AsideMessage, snapshot: BotSnapshot): string {
  if (message.kind === 'user') return 'You took a message back';
  if (message.kind === 'notice') return message.text;
  const { login, modelId } = message.settings;
  return `Now thinking with ${modelNameOf(snapshot, login, modelId)}`;
}

/** Why it does not answer right now, and when it goes on. */
function Holdup({ snapshot }: { snapshot: BotSnapshot }) {
  const { waiting } = snapshot.home;
  if (snapshot.paused || waiting?.what !== 'all') return null;
  const again =
    waiting.until > Date.now() ? `Tries again at ${formatTime(waiting.until)}.` : 'Trying again.';
  return (
    <p className="mx-auto max-w-bubble select-none text-pretty text-center text-caption text-muted">
      {waiting.reason} {again}
    </p>
  );
}
