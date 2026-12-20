// Rich things the bot texts you, like a photo or a link preview in Messages:
// its own message content, never a window into how it works.

import { ChevronRight, CircleCheckFilled, Clock, FileText, Spinner } from '@droidex/icons';
import { cn } from '../../ui/cn';
import { BotAppMark } from '../BotAppMark';
import { BubbleShell } from './BotBubble';
import { setPanel } from './chatStore';
import { APP_NAMES, type ChatItem, type ChecklistLine } from './types';

interface Placement {
  first: boolean;
  last: boolean;
  arriving: boolean;
}

const LINE_ICON: Record<
  ChecklistLine['state'],
  { icon: typeof Clock; className: string; label: string }
> = {
  done: { icon: CircleCheckFilled, className: 'text-success', label: 'Done' },
  waiting: { icon: Clock, className: 'text-warning', label: 'Waiting' },
  running: { icon: Spinner, className: 'animate-spin text-muted', label: 'In progress' },
};

/** Where things stand, one line each: a status, the thing, and a few words on it. */
export function ChecklistBlock({
  item,
  ...placement
}: Placement & { item: Extract<ChatItem, { kind: 'checklist' }> }) {
  return (
    <BubbleShell from="bot" {...placement} className="px-3.5 py-2.5">
      {item.intro && <p className="mb-1.5 text-prose">{item.intro}</p>}
      <ul className="flex flex-col gap-1.5">
        {item.lines.map((line) => {
          const { icon: Icon, className, label } = LINE_ICON[line.state];
          return (
            <li key={line.label} className="flex items-baseline gap-2">
              <Icon
                className={cn('size-icon-sm shrink-0 translate-y-0.5', className)}
                aria-label={label}
              />
              <span className="text-body-strong text-primary">{line.label}</span>
              <span className="min-w-0 text-body text-muted">{line.detail}</span>
            </li>
          );
        })}
      </ul>
    </BubbleShell>
  );
}

/** A file the bot made, sent like an attachment: open it in the panel's Files. */
export function FileCard({
  item,
  ...placement
}: Placement & { item: Extract<ChatItem, { kind: 'file' }> }) {
  return (
    <BubbleShell from="bot" {...placement} last={false} className="w-72 max-w-full">
      <button
        type="button"
        onClick={() => {
          setPanel({ open: true, tab: 'files' });
        }}
        className="flex w-full items-center gap-3 rounded-xl p-2 pr-3 text-left transition-colors duration-quick ease-out hover:bg-active"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface text-secondary">
          <FileText className="size-icon-md" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body-strong text-primary">{item.name}</span>
          <span className="block truncate text-caption text-muted">{item.meta}</span>
        </span>
        <ChevronRight className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
      </button>
    </BubbleShell>
  );
}

/** An app the bot can now use, confirmed in the chat. */
export function ConnectionBlock({
  item,
  ...placement
}: Placement & { item: Extract<ChatItem, { kind: 'connection' }> }) {
  return (
    <BubbleShell from="bot" {...placement} className="flex items-center gap-2.5 px-3.5 py-2">
      <BotAppMark app={item.app} className="text-primary" />
      <span className="text-body-strong text-primary">{APP_NAMES[item.app]}</span>
      <span className="text-caption text-success">Connected</span>
    </BubbleShell>
  );
}
