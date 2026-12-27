import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from '@droidex/icons';
import type { BotActivityDetail, BotSnapshot } from '@droidex/protocol';
import { cn } from '../../ui/cn';
import { Collapse } from '../../ui/Collapse';
import { accountName } from '../accounts';
import { BotAvatar } from '../BotAvatar';
import { lookOf, nameOf } from '../botView';
import { HarnessMark } from '../kit/BotCard';
import { dayName, formatTime } from './chatTime';
import { wordsOf } from './thread';

type Event = BotActivityDetail['timeline'][number];

interface Step extends Event {
  title: string;
  mark: ReactNode;
  /** What was said, when it is more than the title. */
  words?: string;
}

const SHOWN_AT_FIRST = 3;
const ONE_MOMENT_MS = 60_000;

/** How a job went, newest first: who did what and when, with their own words under it. */
export function JobStory({
  detail,
  snapshot,
}: {
  detail: BotActivityDetail;
  snapshot: BotSnapshot;
}) {
  const [all, setAll] = useState(false);
  const steps = toSteps(detail, snapshot).reverse();
  const earlier = steps.slice(SHOWN_AT_FIRST);
  const folds = earlier.length > 0;
  if (steps.length === 0) return null;
  return (
    <section aria-label="So far">
      <h3 className="pb-3 text-label text-muted">So far</h3>
      <Steps steps={steps.slice(0, SHOWN_AT_FIRST)} goesOn={folds} />
      {folds && (
        <>
          <Collapse open={all}>
            <Steps steps={earlier} goesOn />
          </Collapse>
          <ShowEarlier
            count={earlier.length}
            open={all}
            onToggle={() => {
              setAll(!all);
            }}
          />
        </>
      )}
    </section>
  );
}

/** Ends a list that shows only its newest, and brings in the rest. */
export function ShowEarlier({
  count,
  open,
  onToggle,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="group -ml-2 flex items-center gap-3 rounded-md py-1.5 pl-2 pr-3 text-body-strong text-primary transition-colors duration-quick ease-out hover:bg-elevated active:bg-active"
    >
      <span className="flex size-icon-md items-center justify-center">
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'size-icon-sm transition-transform duration-fast ease-smooth-out motion-reduce:transition-none',
            open && 'rotate-180',
          )}
        />
      </span>
      {open ? 'Show less' : `Show ${String(count)} earlier`}
    </button>
  );
}

function Steps({ steps, goesOn }: { steps: Step[]; /** More follows. */ goesOn: boolean }) {
  return (
    <ol>
      {steps.map((step, index) => (
        <StepRow
          key={`${String(step.at)}-${step.kind}-${step.text}`}
          step={step}
          last={!goesOn && index === steps.length - 1}
        />
      ))}
    </ol>
  );
}

/** What happened on a job, oldest first, by who did it. */
export function toSteps({ timeline, children }: BotActivityDetail, snapshot: BotSnapshot): Step[] {
  const botName = nameOf(snapshot);
  const botMark = <BotAvatar look={lookOf(snapshot)} mood="idle" size={20} badge={false} />;
  const steps: Step[] = [];
  for (const event of timeline) {
    const { at, kind, text, chat, command } = event;
    const child = children.find((one) => one.chat === chat);
    const agent = child ? accountName(snapshot.customize, child.login) : 'An agent';
    const agentMark = child && <HarnessMark provider={child.login.provider} />;
    switch (kind) {
      // "Done when" already shows what proves each part.
      case 'evidence':
        break;
      case 'report':
        steps.push({ ...event, title: `${agent} reported`, mark: agentMark, words: text });
        break;
      case 'decision':
        steps.push({
          ...event,
          title: text.replace(/\.$/, ''),
          mark: command && agentMark,
          ...(command !== undefined && { words: command }),
        });
        break;
      case 'question':
        steps.push({ ...event, title: `${agent} asked`, mark: agentMark, words: text });
        break;
      case 'answer':
        steps.push({ ...event, title: `${botName} answered`, mark: botMark, words: text });
        break;
      case 'message':
        steps.push(
          chat
            ? { ...event, title: `${botName} told ${agent}`, mark: botMark, words: text }
            : { ...event, title: 'You said', mark: null, words: wordsOf(text) },
        );
        break;
      default: {
        const last = steps.at(-1);
        // It is set up, started and handed over in one go; only where that led is worth a line.
        if (kind === 'status' && last?.kind === 'status' && at - last.at < ONE_MOMENT_MS)
          steps.pop();
        steps.push({ ...event, title: text.replace(/\.$/, ''), mark: null });
      }
    }
  }
  return steps;
}

function StepRow({ step, last }: { step: Step; last: boolean }) {
  const { at, title, mark, words, command } = step;
  const day = dayName(at);
  return (
    <StepItem mark={mark} last={last}>
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 text-pretty break-words text-body-strong text-primary">
            {title}
          </span>
          <time className="shrink-0 text-caption tabular-nums text-muted">
            {day === 'Today' ? formatTime(at) : `${day} ${formatTime(at)}`}
          </time>
        </p>
        {words && <Words text={words} code={command !== undefined} className="mt-0.5" />}
      </div>
    </StepItem>
  );
}

/** One of several steps, joined to the next by a line. */
export function StepItem({
  mark,
  last,
  children,
}: {
  mark: ReactNode;
  last: boolean;
  children: ReactNode;
}) {
  return (
    <li className={cn('relative flex gap-3', !last && 'pb-4')}>
      {!last && (
        <span
          aria-hidden="true"
          className="absolute bottom-0.5 left-2 top-5 w-px -translate-x-1/2 bg-divider"
        />
      )}
      <StepMark>{mark}</StepMark>
      {children}
    </li>
  );
}

/** Who did it, or a dot where nobody did. */
export function StepMark({ children }: { children: ReactNode }) {
  return (
    <span
      className="mt-px flex size-icon-md shrink-0 items-center justify-center"
      aria-hidden="true"
    >
      {children ?? <span className="size-1.5 rounded-full bg-muted" />}
    </span>
  );
}

/** Two lines of what was said, and the rest when you ask for it. */
export function Words({
  text,
  code = false,
  className,
}: {
  text: string;
  /** A command, set as one. */
  code?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const words = useRef<HTMLParagraphElement>(null);
  // How much fits depends on the panel's width, so it is measured, and only while folded.
  useEffect(() => {
    const shown = words.current;
    if (!shown || open) return;
    const observer = new ResizeObserver(() => {
      setCut(shown.scrollHeight > shown.clientHeight + 1);
    });
    observer.observe(shown);
    return () => {
      observer.disconnect();
    };
  }, [open, text]);
  return (
    <div className={cn('relative', className)}>
      {cut && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
          className="absolute -inset-x-2 -inset-y-1 flex items-end justify-end rounded-md px-2 py-1 text-body-strong text-primary transition-colors duration-quick ease-out hover:bg-elevated active:bg-active"
        >
          {open ? 'Less' : 'More'}
        </button>
      )}
      <p
        ref={words}
        className={cn(
          'relative break-words text-secondary',
          code ? 'font-mono text-code' : 'text-pretty text-body',
          cut && 'pointer-events-none',
          cut && !open && 'bot-words-cut',
          open ? cn('pb-5', code ? 'whitespace-pre-wrap' : 'whitespace-pre-line') : 'line-clamp-2',
        )}
      >
        {text}
      </p>
    </div>
  );
}
