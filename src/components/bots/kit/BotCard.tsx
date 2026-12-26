// The shell every bot card is built from, so they all share one set of lines:
// 20px from the card's edge to anything in it, a 12px gap after the leading
// mark, and whatever trails ends 20px from the right edge. Rows separate by
// their own padding, never a line.

import type { ReactNode } from 'react';
import { ChevronRight, ExternalLink } from '@droidex/icons';
import type { ProviderKind, ReasoningEffort } from '@droidex/protocol';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../../../features/providers/providerIdentity';
import { ModelIcon } from '../../ModelIcon';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { FoldChevron } from '../../ui/Collapse';

export function BotCard({
  label,
  flush = false,
  children,
}: {
  /** What the card is, for people who can't see it. */
  label: string;
  /** The content runs to the card's edges, as a picture does. */
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <Card
      as="section"
      aria-label={label}
      className={cn('bot-card relative w-full max-w-xl overflow-hidden', !flush && 'py-2.5')}
    >
      {children}
    </Card>
  );
}

/** The card's own line: a mark, what this is, and one trailing word or badge. With `fold` it opens and closes the rest. */
export function BotCardHeader({
  icon,
  title,
  meta,
  fold,
}: {
  icon?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  fold?: { open: boolean; onToggle: () => void };
}) {
  const content = (
    <>
      {icon}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {meta}
    </>
  );
  return (
    <header className="px-2">
      <h3 className="text-prose text-secondary">
        {fold ? (
          <button
            type="button"
            aria-expanded={fold.open}
            onClick={fold.onToggle}
            className="group flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors duration-quick ease-out hover:bg-elevated active:bg-active"
          >
            {content}
            <FoldChevron open={fold.open} />
          </button>
        ) : (
          <span className="flex items-center gap-2 px-3 py-2">{content}</span>
        )}
      </h3>
    </header>
  );
}

/** Ends every row that opens something, so you can tell before you reach for it. */
export function OpensMark({ outside = false }: { outside?: boolean }) {
  const Mark = outside ? ExternalLink : ChevronRight;
  return <Mark aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />;
}

/**
 * One thing in a card: a mark or tile, its name, a quiet line under it, and
 * what trails. With `onOpen` the whole row is the button.
 */
export function BotCardRow({
  leading,
  title,
  detail,
  trailing,
  muted = false,
  onOpen,
  opensOutside = false,
}: {
  leading: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  muted?: boolean;
  onOpen?: () => void;
  /** It opens in another app. */
  opensOutside?: boolean;
}) {
  const content = (
    <>
      {leading}
      <RowText title={title} detail={detail} muted={muted} />
      {trailing}
    </>
  );
  const layout = 'flex w-full items-center gap-3 px-3 py-2';
  return (
    <div className="px-2">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className={cn(
            layout,
            'group/row rounded-lg text-left transition-colors duration-quick ease-out hover:bg-elevated active:bg-active',
          )}
        >
          {content}
          <OpensMark outside={opensOutside} />
        </button>
      ) : (
        <div className={layout}>{content}</div>
      )}
    </div>
  );
}

export function RowText({
  title,
  detail,
  muted = false,
}: {
  title: ReactNode;
  detail?: ReactNode;
  muted?: boolean;
}) {
  return (
    <span className="min-w-0 flex-1">
      <span
        className={cn(
          'block truncate text-prose font-medium',
          muted ? 'text-muted' : 'text-primary',
        )}
      >
        {title}
      </span>
      {detail && <span className="mt-0.5 block truncate text-body text-muted">{detail}</span>}
    </span>
  );
}

export function BotCardBody({ children }: { children: ReactNode }) {
  return <div className="px-5 py-2">{children}</div>;
}

/** The card's actions: the one to take first, then the way out. */
export function BotCardActions({ children }: { children: ReactNode }) {
  return <footer className="flex flex-wrap items-center gap-2 px-5 pb-2.5 pt-3">{children}</footer>;
}

/** What an agent may do to your files. */
export const ROLE_LABEL = { reader: 'Reads', writer: 'Edits' } as const;

export function effortName(effort: ReasoningEffort): string {
  return effort === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** A 32px tile that holds an app's or an agent's mark. */
export function Tile({ children }: { children: ReactNode }) {
  return (
    <span className="flex size-control-md shrink-0 items-center justify-center rounded-lg bg-elevated text-primary transition-colors duration-quick ease-out group-hover/row:bg-active">
      {children}
    </span>
  );
}

export function HarnessMark({ provider, size = 16 }: { provider: ProviderKind; size?: number }) {
  return (
    <span
      className="flex shrink-0 text-primary"
      role="img"
      aria-label={PROVIDER_LABELS[provider]}
      title={PROVIDER_LABELS[provider]}
    >
      <ModelIcon provider={PROVIDER_MARKS[provider]} size={size} />
    </span>
  );
}
