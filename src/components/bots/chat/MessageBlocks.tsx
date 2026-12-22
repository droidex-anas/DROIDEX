// Rich things the bot texts you, like a photo or a link preview in Messages:
// its own message content, never a window into how it works.

import { ChevronRight, FileText } from '@droidex/icons';
import { BubbleShell } from './BotBubble';
import { setPanel } from './chatStore';
import type { ChatItem } from './types';

interface Placement {
  first: boolean;
  last: boolean;
  arriving: boolean;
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
