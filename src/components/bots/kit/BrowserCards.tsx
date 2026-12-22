// The bot in its browser, at every size: a card in the chat, the view beside
// it, a strip once the page is elsewhere or done, and a small card that stays
// with you when you leave the chat. The page is a slot, so the live picture of
// a real page and a sample one sit in the same frame.

import { useState, type PointerEvent, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import type { BotLook } from '@droidex/protocol';
import { ChevronDown, Globe, MousePointer, PanelRight } from '@droidex/icons';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { AgentCursor } from '../../AgentCursor';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Tooltip } from '../../ui/Tooltip';
import { cn } from '../../ui/cn';
import { BotAvatar } from '../BotAvatar';
import { BotCard } from './BotCard';
import type { BotBrowser } from './contract';
import { MoodMark } from './MoodMark';
import { StatusIcon, type BotStatus } from './status';
import { StepText } from './StepText';

const CURSOR_PX = 22;

/** The page with the bot's cursor on it, gliding from place to place. */
export function BrowserStage({
  browser,
  page,
  className,
}: {
  browser: BotBrowser;
  page: ReactNode;
  className?: string;
}) {
  const { cursor, control, mood } = browser;
  const yours = control === 'you';
  return (
    <div className={cn('relative aspect-browser overflow-hidden bg-elevated', className)}>
      {page}
      {cursor && (
        // As large as the page, so moving it by a share of itself is a share of the page.
        <motion.div
          aria-hidden="true"
          initial={false}
          animate={{
            x: `${String(cursor.x)}%`,
            y: `${String(cursor.y)}%`,
            opacity: yours || mood === 'done' ? 0 : 1,
          }}
          transition={prefersReducedMotion() ? { duration: 0 } : SPRING.panel}
          className="pointer-events-none absolute inset-0"
        >
          <AgentCursor size={CURSOR_PX} working={mood === 'working'} />
        </motion.div>
      )}
      {yours && (
        <motion.p
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0, transition: TRANSITION.open }}
          className="absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-raised px-3 py-1 text-label text-primary shadow-lg"
        >
          <MousePointer className="size-icon-sm text-muted" aria-hidden="true" />
          You have control
        </motion.p>
      )}
    </div>
  );
}

const shortUrl = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** The bot's face, what it is doing, and the one button that matters now. */
function BrowserFooter({
  browser,
  look,
  onTakeOver,
  onHandBack,
}: {
  browser: BotBrowser;
  look: BotLook;
  onTakeOver: () => void;
  onHandBack: () => void;
}) {
  const { mood, control } = browser;
  const asking = mood === 'needs_you' && control === 'bot';
  return (
    <div className="flex min-h-14 items-center gap-3.5 px-5 py-2.5">
      <BotAvatar
        look={look}
        mood={control === 'you' ? 'waiting' : mood}
        size={30}
        cutout="var(--surface)"
      />
      <StepText
        text={
          control === 'you'
            ? 'Watching. Hand it back when you are done.'
            : (browser.steps.at(-1) ?? '')
        }
        live={control === 'bot' && (mood === 'thinking' || mood === 'working')}
        className={cn('flex-1 text-body-lg', asking ? 'text-primary' : 'text-secondary')}
      />
      {control === 'you' ? (
        <Button variant="primary" onClick={onHandBack}>
          Hand back
        </Button>
      ) : (
        mood !== 'done' && (
          <Button variant={asking ? 'primary' : 'secondary'} onClick={onTakeOver}>
            Take over
          </Button>
        )
      )}
    </div>
  );
}

const STRIP_STATUS: Record<BotBrowser['mood'], BotStatus> = {
  thinking: 'running',
  working: 'running',
  stuck: 'waiting',
  needs_you: 'needs-you',
  done: 'done',
};

/**
 * In the chat: the live page, the bot's cursor, and Take over. It folds to one
 * line when it is done or open beside the chat, and that line unfolds it again.
 */
export function BrowserCard({
  browser,
  look,
  page,
  beside,
  onOpenBeside,
  onTakeOver,
  onHandBack,
}: {
  browser: BotBrowser;
  look: BotLook;
  page: ReactNode;
  /** It is open beside the chat now. */
  beside: boolean;
  onOpenBeside: () => void;
  onTakeOver: () => void;
  onHandBack: () => void;
}) {
  const [unfolded, setUnfolded] = useState(false);
  const done = browser.mood === 'done';
  const folded = beside || (done && !unfolded);
  const now = browser.steps.at(-1) ?? '';
  return (
    <BotCard label={`Browser: ${now}`} flush>
      <button
        type="button"
        aria-expanded={!folded}
        disabled={!done && !beside}
        onClick={() => {
          if (beside) onOpenBeside();
          else setUnfolded(!unfolded);
        }}
        className={cn(
          'flex h-12 w-full items-center gap-3 pl-5 text-left',
          // The open-beside button sits over the row's right end.
          beside || done ? 'pr-5' : 'pr-14',
        )}
      >
        {folded ? (
          <StatusIcon status={STRIP_STATUS[browser.mood]} />
        ) : (
          <Globe className="size-icon-md shrink-0 text-muted" aria-hidden="true" />
        )}
        <StepText
          text={folded && !done ? now : shortUrl(browser.url)}
          live={folded && (browser.mood === 'thinking' || browser.mood === 'working')}
          className={cn('flex-1 text-body-lg', folded && !done ? 'text-primary' : 'text-secondary')}
        />
        {done && (
          <span className="bot-card-aside shrink-0 text-body tabular-nums text-muted">
            {browser.steps.length} steps
          </span>
        )}
        {done && !beside && (
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'size-icon-sm shrink-0 text-muted transition-transform duration-quick ease-out',
              !folded && 'rotate-180',
            )}
          />
        )}
        {beside && (
          <PanelRight
            className="size-icon-md shrink-0 text-muted"
            aria-label="Open beside the chat"
          />
        )}
      </button>
      {!done && !beside && (
        <Tooltip
          label="Open beside the chat"
          className="absolute right-3 top-0 flex h-12 items-center"
        >
          <Button
            variant="ghost"
            size="sm"
            icon={PanelRight}
            aria-label="Open beside the chat"
            onClick={onOpenBeside}
          />
        </Tooltip>
      )}
      <div className="expand-rows" data-open={!folded || undefined}>
        <div className="min-h-0 overflow-hidden" inert={folded}>
          <BrowserStage browser={browser} page={page} />
          {!done && (
            <BrowserFooter
              browser={browser}
              look={look}
              onTakeOver={onTakeOver}
              onHandBack={onHandBack}
            />
          )}
        </div>
      </div>
    </BotCard>
  );
}

/** Beside the chat: the page as large as the panel, and every step so far under it. */
export function BrowserView({
  browser,
  look,
  page,
  onTakeOver,
  onHandBack,
}: {
  browser: BotBrowser;
  look: BotLook;
  page: ReactNode;
  onTakeOver: () => void;
  onHandBack: () => void;
}) {
  const steps = browser.steps.map((text, index) => ({ id: `${String(index)}-${text}`, text }));
  return (
    <div className="flex flex-col gap-6 px-4 pb-6 pt-1">
      <Card className="overflow-hidden">
        <p className="flex h-12 items-center gap-3 px-5 text-body-lg text-secondary">
          <Globe className="size-icon-md shrink-0 text-muted" aria-hidden="true" />
          <span className="truncate">{shortUrl(browser.url)}</span>
        </p>
        <BrowserStage browser={browser} page={page} />
        <BrowserFooter
          browser={browser}
          look={look}
          onTakeOver={onTakeOver}
          onHandBack={onHandBack}
        />
      </Card>
      <section aria-label="Steps">
        <h3 className="px-5 pb-1.5 text-body text-muted">Steps</h3>
        <ol className="flex flex-col">
          {steps.map(({ id, text }, index) => {
            const current = index === steps.length - 1;
            return (
              <motion.li
                key={id}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0, transition: TRANSITION.open }}
                className="flex items-center gap-3 px-5 py-2 text-body-lg text-secondary"
              >
                <StatusIcon status={current ? STRIP_STATUS[browser.mood] : 'done'} />
                <span className={cn('min-w-0', current && 'text-primary')}>{text}</span>
              </motion.li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}

/** With you wherever you go while the bot browses: press it to go back to the chat. */
export function BrowserAway({
  name,
  browser,
  look,
  page,
  onOpen,
}: {
  name: string;
  browser: BotBrowser;
  look: BotLook;
  page: ReactNode;
  onOpen: () => void;
}) {
  const asking = browser.mood === 'needs_you';
  const now = browser.steps.at(-1) ?? '';
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Back to ${name}: ${now}`}
      className="block w-72 overflow-hidden rounded-xl bg-raised text-left shadow-lg transition-colors duration-quick ease-out hover:bg-raised-hover"
    >
      <BrowserStage browser={browser} page={page} />
      <span className="flex items-center gap-3 px-4 py-3">
        <BotAvatar look={look} mood={browser.mood} size={26} badge={false} cutout="var(--raised)" />
        <StepText
          text={now}
          live={!asking && browser.mood !== 'done'}
          className={cn('flex-1 text-body', asking ? 'text-primary' : 'text-secondary')}
        />
        <MoodMark mood={browser.mood} />
      </span>
    </button>
  );
}

/** Proof as a picture: the page before and after, with a handle to wipe between them. */
export function BeforeAfterCard({
  title,
  before,
  after,
}: {
  title: string;
  before: ReactNode;
  after: ReactNode;
}) {
  const [split, setSplit] = useState(50);
  const wipe = (event: PointerEvent<HTMLInputElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setSplit(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100)));
  };
  return (
    <BotCard label={`Before and after: ${title}`} flush>
      <div className="relative aspect-browser overflow-hidden bg-elevated">
        {after}
        <div
          className="absolute inset-0"
          style={{ clipPath: `inset(0 ${String(100 - split)}% 0 0)` }}
        >
          {before}
        </div>
        <Caption side="left" shown={split > 18}>
          Before
        </Caption>
        <Caption side="right" shown={split < 82}>
          After
        </Caption>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-text shadow-lg"
          style={{ left: `${String(split)}%` }}
        >
          <span className="absolute left-1/2 top-1/2 h-9 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-text shadow-lg" />
        </span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(split)}
          aria-label="Compare before and after"
          onChange={(event) => {
            setSplit(Number(event.target.value));
          }}
          onPointerDown={wipe}
          onPointerMove={(event) => {
            if (event.buttons === 1) wipe(event);
          }}
          className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
        />
      </div>
      <p className="px-5 py-3.5 text-body-lg font-medium text-primary">{title}</p>
    </BotCard>
  );
}

function Caption({
  side,
  shown,
  children,
}: {
  side: 'left' | 'right';
  shown: boolean;
  children: string;
}) {
  return (
    <span
      className={cn(
        'pointer-events-none absolute bottom-3 rounded-full bg-raised px-2.5 py-0.5 text-label text-primary shadow-sm transition-opacity duration-quick ease-out',
        side === 'left' ? 'left-3' : 'right-3',
        !shown && 'opacity-0',
      )}
    >
      {children}
    </span>
  );
}
