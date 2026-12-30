// The bot in its browser: a card in the chat, and a small one that stays with
// you when you leave the chat. The page is a slot, so the live picture of a
// real page and a sample one sit in the same frame.

import { useState, type PointerEvent, type ReactNode } from 'react';
import { BOT_DEFAULT_NAME, type BotLook } from '@droidex/protocol';
import { Globe } from '@droidex/icons';
import { describeLink } from '../../../lib/linkPresentation';
import { AgentCursor } from '../../AgentCursor';
import { LinkBadge } from '../../transcript/LinkBadge';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { BotAvatar } from '../BotAvatar';
import { BotCard } from './BotCard';
import type { BotBrowser } from './contract';
import { MoodMark } from './MoodMark';
import { StepText } from './StepText';

/** A sample page with the bot's cursor on it, gliding from place to place. */
export function BrowserStage({
  browser,
  page,
  className,
}: {
  browser: BotBrowser;
  page: ReactNode;
  className?: string;
}) {
  const { cursor, mood } = browser;
  return (
    <div className={cn('relative aspect-browser overflow-hidden bg-elevated', className)}>
      {page}
      {cursor && mood !== 'done' && (
        <div
          aria-hidden="true"
          className="agent-cursor-layer pointer-events-none absolute inset-0 overflow-hidden"
        >
          <AgentCursor
            x={`${String(cursor.x)}%`}
            y={`${String(cursor.y)}%`}
            look="droidex"
            name={BOT_DEFAULT_NAME}
          />
        </div>
      )}
    </div>
  );
}

/** Who is at a page: the bot, nobody, or you, who took it from the bot. */
export type PageState = 'live' | 'open' | 'yours';

const PAGE_STATE: Record<PageState, { word: string; dot: string }> = {
  live: { word: 'Live', dot: 'bot-live-dot bg-success' },
  open: { word: 'Still open', dot: 'bg-muted' },
  yours: { word: 'You have it', dot: 'bg-accent' },
};

/** In the chat from when it goes to a page: the site, the page as it looks, and the two ways in. */
export function BrowserCard({
  url,
  state,
  page,
  onOpen,
  onTakeControl,
  onHandBack,
}: {
  url: string;
  state: PageState;
  /** Left out where the page cannot be drawn. */
  page?: ReactNode;
  onOpen: () => void;
  onTakeControl: () => void;
  onHandBack: () => void;
}) {
  const link = describeLink(url);
  const site = link?.host.replace(/^www\./, '') ?? 'A page';
  const { word, dot } = PAGE_STATE[state];
  return (
    <BotCard label={`In its browser: ${site}`} flush>
      <header className="px-5 py-3">
        <HeaderLine
          mark={
            link ? (
              <LinkBadge key={link.host} link={link} className="size-icon-md" />
            ) : (
              <Globe className="size-icon-md text-secondary" aria-hidden="true" />
            )
          }
          className="text-prose font-medium text-primary"
        >
          {site}
        </HeaderLine>
        <HeaderLine
          mark={<span className={cn('size-2 rounded-full', dot)} aria-hidden="true" />}
          className="text-body text-secondary"
        >
          {word}
        </HeaderLine>
      </header>
      {page && (
        <div className="relative aspect-browser overflow-hidden bg-elevated">
          {page}
          <button
            type="button"
            tabIndex={-1}
            aria-label="Open browser"
            onClick={onOpen}
            className="absolute inset-0 cursor-pointer"
          />
        </div>
      )}
      <footer className="flex flex-wrap items-center justify-end gap-2 p-3">
        <Button onClick={onOpen}>Open browser</Button>
        {state === 'yours' ? (
          <Button variant="primary" onClick={onHandBack}>
            Hand back
          </Button>
        ) : (
          <Button onClick={onTakeControl}>Take control</Button>
        )}
      </footer>
    </BotCard>
  );
}

/** A mark and a line of text; the marks of both lines share one centre. */
function HeaderLine({
  mark,
  className,
  children,
}: {
  mark: ReactNode;
  className: string;
  children: string;
}) {
  return (
    <p className={cn('flex items-center gap-3', className)}>
      <span className="flex w-icon-md shrink-0 justify-center">{mark}</span>
      <span className="min-w-0 truncate">{children}</span>
    </p>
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
      className="block w-72 overflow-hidden rounded-lg bg-raised text-left shadow-lg transition-colors duration-quick ease-out hover:bg-raised-hover"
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
          <span className="absolute left-1/2 top-1/2 h-control-md w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-text shadow-lg" />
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
      <p className="px-5 py-3 text-prose font-medium text-primary">{title}</p>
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
