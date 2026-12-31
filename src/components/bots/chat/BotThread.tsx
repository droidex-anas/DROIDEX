import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowDown } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { ScrollEdgeFade } from '../../ui/ScrollEdgeFade';
import { useScrolling } from '../../ui/useScrolling';
import { BotAvatar } from '../BotAvatar';
import { reactBot } from '../botReactions';
import { useBotStatus } from '../botStatus';
import { modelNameOf, nameOf } from '../botView';
import { attempt } from './act';
import { BotTextBubble, BubbleRow, TextBubble } from './BotBubble';
import type { BubbleTools } from './BubbleActions';
import { BOT_ID, closeReading, read, readBotUi, setBotUi, useBotUi, type Reading } from './botUi';
import { dayName, formatTime } from './chatTime';
import { DecisionItem } from './DecisionItem';
import { JobCard } from './JobCard';
import { SentFiles } from './MessageFiles';
import { OfferItem } from './OfferItem';
import { LiveApp } from './LiveApp';
import { LivePage } from './LivePage';
import { opensToRead } from './reading';
import { NotDelivered, Receipt } from './Receipt';
import {
  readMessage,
  takesAnswer,
  withReceipt,
  type AsideMessage,
  type ThreadEntry,
} from './thread';
import { DOING_PX, DoingBubble } from './DoingBubble';
import { AtWork, NoAnswer, ReadHere, SpeakerFace, SpeakerName, type Speaker } from './TeammateTurn';
import { Unfold } from './Unfold';

/** A gap this long between two messages gets a time header, as in Messages. */
const GAP_FOR_TIME_MS = 30 * 60 * 1000;
/** Within this of the bottom, the chat stays pinned there as messages arrive. */
const PIN_SLACK_PX = 24;
/** This close to the top, the messages before these are fetched. */
const OLDER_AHEAD_PX = 400;

type Side = 'you' | 'bot' | 'teammate' | 'aside';

interface Run {
  side: Side;
  /** Which teammate's, on that side. */
  speaker?: Speaker;
  entries: ThreadEntry[];
  /** "Today 7:48" above the run, when time passed before it. */
  header: string | null;
}

const SIDE: Record<ThreadEntry['kind'], Side> = {
  yours: 'you',
  bots: 'bot',
  job: 'bot',
  decision: 'bot',
  offer: 'bot',
  page: 'bot',
  app: 'bot',
  doing: 'bot',
  teammate: 'teammate',
  'at-work': 'teammate',
  aside: 'aside',
};

function speakerOf(entry: ThreadEntry): Speaker | undefined {
  if (entry.kind === 'teammate') return entry.message.teammate;
  return entry.kind === 'at-work' ? entry.teammate : undefined;
}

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
    const speaker = speakerOf(entry);
    const run = runs.at(-1);
    if (run?.side === side && run.speaker?.id === speaker?.id && header === null)
      run.entries.push(entry);
    else runs.push({ side, speaker, entries: [entry], header });
  }
  // The bot's place at the end is always there, for its typing to come and go in.
  const end = runs.findLastIndex(({ entries: [first] }) => first.kind !== 'at-work') + 1;
  if (end === 0 || runs[end - 1].side !== 'bot')
    runs.splice(end, 0, { side: 'bot', entries: [], header: null });
  return runs;
}

/** By what of yours it follows, so a reply keeps the place its typing had while others write around it. */
function keysOf(runs: readonly Run[]): string[] {
  let yours = '';
  let who: string[] = [];
  return runs.map(({ side, speaker, entries }) => {
    if (side === 'you') {
      yours = entries[0].id;
      who = [];
      return yours;
    }
    const whose = speaker?.id ?? side;
    who.push(whose);
    return `${whose} ${String(who.filter((one) => one === whose).length)} after ${yours}`;
  });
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
  // Once older ones are let go, those from before then come back as still.
  const [openedAt, setOpenedAt] = useState(() => Date.now());
  useScrolling(scrollRef);
  const loaded = useBot((state) => state.homeLoaded);
  const { met } = useBotStatus();
  const loadOlder = useOlder(scrollRef);
  const { reading } = useBotUi();

  const runs = toRuns(entries);
  const keys = keysOf(runs);
  const latest = runs.findLastIndex(({ side }) => side === 'bot');
  const lastYou = entries.findLast((entry) => entry.kind === 'yours');
  const receipts = withReceipt(entries);
  // Only the newest open question takes the number keys, so one press answers one question.
  const answering = entries.findLast(
    (entry) => entry.kind === 'decision' && takesAnswer(entry.decision),
  );

  // Sending always brings you back down to your message, as in Messages.
  const sent = lastYou && lastYou.at >= openedAt ? lastYou.id : undefined;
  useLayoutEffect(() => {
    if (sent === undefined) return;
    pinned.current = true;
    closeReading();
  }, [sent]);

  // The pin holds through every change of size: a message unfolding at the end, a
  // taller composer, or the panel docking beside the chat and rewrapping it.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    return () => {
      observer.disconnect();
      letOlderGo();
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
    if (distance < PIN_SLACK_PX) {
      pinned.current = true;
      if (letOlderGo()) setOpenedAt(Date.now());
    }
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
    <div inert={reading !== null} className="relative col-start-1 row-start-1 min-h-0">
      {/* Its scroll is no movement, so nothing in it glides when older messages come in above. */}
      <motion.div
        layoutScroll
        ref={scrollRef}
        onScroll={onScroll}
        data-keyboard-motion="pin"
        className="bot-thread scrollbar-while-scrolling h-full overflow-y-auto overflow-x-hidden overscroll-contain"
      >
        {/* Re-centres with a glide when the panel opens or closes beside it. */}
        <motion.div
          layout="position"
          layoutDependency={besidePanel}
          transition={SPRING.panel}
          className="bot-measure flex flex-col pb-6 pt-24"
        >
          <Pinned value={pinned}>
            {runs.map((run, index) => (
              <RunView
                key={keys[index]}
                run={run}
                latest={index === latest}
                snapshot={snapshot}
                openedAt={openedAt}
                answering={answering?.id}
                receipts={receipts}
              />
            ))}
          </Pinned>
          <Holdup snapshot={snapshot} />
        </motion.div>
      </motion.div>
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
      <p className="max-w-sm text-pretty text-prose text-muted">
        Text {name} like you would a colleague. It gets agents on the work and tells you how it
        went.
      </p>
    </motion.div>
  );
}

/**
 * At the end of the chat or on leaving it. A reply still quotes one that may be
 * among them, also while it is on its way: if it fails, you get it back to send again.
 */
function letOlderGo(): boolean {
  const replying = readBotUi().replyTo !== null || bot.getState().homeSending.length > 0;
  return !replying && bot.dropOlderHome();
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
  receipts: readonly string[];
}) {
  const { look, mood } = useBotStatus();
  const now = run.entries.at(-1);
  const typing = now?.kind === 'doing' && now.doing === 'typing';
  const atWork = now?.kind === 'at-work';
  const { speaker } = run;
  const isArriving = ({ at }: ThreadEntry) => at === null || at > openedAt;
  const followed = useFollowed(run.entries);
  const bubbles = (
    <AnimatePresence custom={followed !== undefined}>
      {speaker && (
        <Unfold key="name" arriving={isArriving(run.entries[0])}>
          <SpeakerName speaker={speaker} atWork={atWork} />
        </Unfold>
      )}
      {run.entries.map((entry, index) => (
        <Unfold
          key={entry.id}
          arriving={isArriving(entry)}
          from={entry.id === followed ? DOING_PX : 0}
          className={cn(
            run.side === 'you' ? 'items-end' : 'items-start',
            index > 0 && spaceBetween(run.entries[index - 1], entry),
          )}
        >
          <EntryView
            entry={entry}
            snapshot={snapshot}
            first={index === 0}
            last={index === run.entries.length - 1}
            arriving={isArriving(entry)}
            answering={entry.id === answering}
            receipt={receipts.includes(entry.id)}
          />
        </Unfold>
      ))}
    </AnimatePresence>
  );

  let face: ReactNode;
  if (speaker) face = <SpeakerFace speaker={speaker} atWork={atWork} />;
  else if (run.side === 'bot')
    face = (
      <BotAvatar
        look={look}
        mood={latest ? mood : 'idle'}
        size={28}
        badge={false}
        botId={latest ? BOT_ID : undefined}
        talking={latest && typing}
        followPointer={latest}
      />
    );
  let body = bubbles;
  if (face)
    body = (
      <div className="flex items-end gap-3">
        {/* It takes no height of its own, so the room is all the bubbles'. */}
        <span
          data-bot-rests={!latest || undefined}
          className="mb-px flex h-0 w-7 shrink-0 items-end justify-center"
        >
          <AnimatePresence>
            {run.entries.length > 0 && (
              <motion.span key="face" exit={{ opacity: 0, transition: TRANSITION.move }}>
                {face}
              </motion.span>
            )}
          </AnimatePresence>
        </span>
        <div className="relative min-w-0 flex-1">{bubbles}</div>
      </div>
    );
  return (
    <section>
      <AnimatePresence>
        {run.entries.length > 0 && (
          <Unfold key="above" arriving={isArriving(run.entries[0])} className="pt-4">
            {run.header && (
              <p className="select-none pb-4 text-center text-caption text-muted">{run.header}</p>
            )}
          </Unfold>
        )}
      </AnimatePresence>
      {body}
    </section>
  );
}

/** The entry that came where a bubble showed it at work. It takes over that room, so nothing above dips. */
function useFollowed(entries: readonly ThreadEntry[]): string | undefined {
  const last = entries.at(-1);
  const waits = last?.kind === 'doing' || last?.kind === 'at-work';
  const count = entries.length;
  const [seen, setSeen] = useState<{ waits: boolean; count: number; followed?: string }>({
    waits,
    count,
  });
  if (seen.waits !== waits || seen.count !== count)
    setSeen({
      waits,
      count,
      ...(seen.waits && !waits && count >= seen.count && { followed: last?.id }),
    });
  return seen.followed;
}

const CARDS = new Set<ThreadEntry['kind']>(['job', 'decision', 'offer', 'page', 'app']);
const isCard = ({ kind }: ThreadEntry) => CARDS.has(kind);

function spaceBetween(above: ThreadEntry, entry: ThreadEntry): string {
  if (entry.kind === 'aside') return 'pt-2';
  return isCard(above) || isCard(entry) ? 'pt-2.5' : 'pt-0.5';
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
    case 'page':
      return (
        <Card arriving={placement.arriving}>
          <LivePage chat={entry.chat} />
        </Card>
      );
    case 'app':
      return (
        <Card arriving={placement.arriving}>
          <LiveApp />
        </Card>
      );
    case 'at-work':
      return <AtWork speaker={entry.teammate} first={placement.first} />;
    case 'teammate': {
      const { message, id, at } = entry;
      const onReply = () => {
        setBotUi({ replyTo: id });
      };
      if (message.failed) return <NoAnswer message={message} />;
      return (
        <BubbleRow
          id={id}
          at={at}
          from="bot"
          tools={{ onReply, onOpen: openerOf({ text: message.text, message }) }}
        >
          <ReadHere message={message} />
          <BotTextBubble {...placement} text={message.text} />
        </BubbleRow>
      );
    }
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
    case 'offer':
      return (
        <BubbleRow id={entry.id} at={entry.at} from="bot" wide>
          <Card arriving={placement.arriving}>
            <OfferItem message={entry.message} asked={entry.asked} name={nameOf(snapshot)} />
          </Card>
        </BubbleRow>
      );
    case 'yours': {
      const { message, id, at } = entry;
      const { quote, text, pasted, files, library } = readMessage(message.text);
      const alone = pasted.length + files.length + library.length === 0;
      return (
        <>
          {quote && <Quote text={quote} />}
          <BubbleRow
            id={id}
            at={at}
            from="you"
            reaction={message.reaction}
            tools={{ ...toolsForYours(id, snapshot), onOpen: openerOf({ text, message }) }}
          >
            <div className="flex min-w-0 flex-col items-end gap-1">
              <SentFiles pasted={pasted} files={files} library={library} />
              {text && <TextBubble {...placement} first={placement.first && alone} text={text} />}
            </div>
          </BubbleRow>
          {/* With a new text it is there at once, so the chat makes room for both in one move. */}
          <AnimatePresence initial={false}>
            {receipt && (
              <Unfold key="receipt" arriving>
                <Receipt message={message} arriving={placement.arriving} />
              </Unfold>
            )}
          </AnimatePresence>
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
            onOpen: openerOf({ text: message.text, message }),
            react: {
              current: message.reaction,
              onReact: (reaction) => {
                if (reaction) reactBot(BOT_ID, { kind: reaction === '👎' ? 'wince' : 'hop' });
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

function openerOf(reading: Reading): (() => void) | undefined {
  if (!opensToRead(reading.text)) return undefined;
  return () => {
    read(reading);
  };
}

function toolsForYours(id: string, { home }: BotSnapshot): BubbleTools {
  return {
    onReply: () => {
      setBotUi({ replyTo: id });
    },
    ...(home.queued.some(({ messageId }) => messageId === id) && {
      onUnsend: () => {
        void attempt(bot.withdrawHomeMessage(id));
      },
    }),
  };
}

/** A card in the chat rises in like a bubble does. */
function Card({ arriving, children }: { arriving: boolean; children: ReactNode }) {
  const card = useRef<HTMLDivElement>(null);
  useHeldPlace(card);
  return (
    <motion.div
      ref={card}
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

/** Whether the chat stays at its end by itself. */
const Pinned = createContext<{ readonly current: boolean }>({ current: true });

/** A card that begins above what you see grows and folds upwards, so what you read from there on stays put. */
function useHeldPlace(card: RefObject<HTMLElement | null>) {
  const pinned = useContext(Pinned);
  useEffect(() => {
    const scroller = card.current?.closest('.bot-thread');
    if (!card.current || !scroller) return;
    let height = card.current.offsetHeight;
    let changedAt = 0;
    let upwards = false;
    // The scroll moves by whole pixels, a card by parts of one.
    let owed = 0;
    const observer = new ResizeObserver(([{ target, borderBoxSize }]) => {
      const now = performance.now();
      // The same way for as long as one change takes.
      if (now - changedAt > 100) {
        upwards = target.getBoundingClientRect().top < scroller.getBoundingClientRect().top;
        owed = 0;
      }
      changedAt = now;
      const { blockSize } = borderBoxSize[0];
      owed += blockSize - height;
      height = blockSize;
      if (!upwards || pinned.current) return;
      const from = scroller.scrollTop;
      scroller.scrollTop = from + owed;
      owed -= scroller.scrollTop - from;
    });
    observer.observe(card.current);
    return () => {
      observer.disconnect();
    };
  }, [card, pinned]);
}

/** What a text replies to, quoted small and faded above it. */
function Quote({ text }: { text: string }) {
  return (
    <p className="mb-0.5 mt-1 bot-bubble-shape line-clamp-2 max-w-bubble bg-elevated px-3 py-1.5 text-body text-secondary opacity-70">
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
  const { waiting, queued } = snapshot.home;
  // A paused bot goes on by itself only for a text of yours.
  const goesOn = !snapshot.paused || queued.length > 0;
  const held = goesOn && waiting?.what === 'all' ? waiting : null;
  return (
    <AnimatePresence initial={false}>
      {held && (
        <Unfold key="holdup" arriving className="pt-4">
          <p className="mx-auto max-w-bubble select-none text-pretty text-center text-caption text-muted">
            {held.reason}{' '}
            {held.until > Date.now()
              ? `Tries again at ${formatTime(held.until)}.`
              : 'Trying again.'}
          </p>
        </Unfold>
      )}
    </AnimatePresence>
  );
}
