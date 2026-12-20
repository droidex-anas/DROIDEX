import { Activity, CircleCheckFilled, Clock, Spinner } from '@droidex/icons';
import { EmptyState } from '../../ui/EmptyState';
import { cn } from '../../ui/cn';
import { BotAppMark } from '../BotAppMark';
import { groupByDay } from './chatTime';
import type { BotChatState } from './chatStore';
import { revealItem } from './revealItem';
import type { ActivityEntry } from './types';

const STATE: Record<
  ActivityEntry['state'],
  { label: string; tone: string; icon: typeof Clock; iconTone: string }
> = {
  done: { label: 'Done', tone: 'text-muted', icon: CircleCheckFilled, iconTone: 'text-success' },
  needs_you: { label: 'Needs you', tone: 'text-warning', icon: Clock, iconTone: 'text-warning' },
  working: {
    label: 'Working',
    tone: 'text-muted',
    icon: Spinner,
    iconTone: 'animate-spin text-muted',
  },
};

/** What the bot did, newest first by day; a row takes you to where it happened in the chat. */
export function ActivityTab({ chat }: { chat: BotChatState }) {
  if (chat.activity.length === 0) {
    return (
      <EmptyState
        icon={Activity}
        title="Nothing yet"
        description={`Work ${chat.name} does shows up here.`}
      />
    );
  }
  return (
    <div className="flex flex-col">
      {groupByDay(chat.activity).map(({ day, entries }) => (
        <section key={day} aria-label={day}>
          <h3 className="px-3 pb-1 pt-3 text-label text-muted">{day}</h3>
          {entries.map((entry) => (
            <ActivityRow key={entry.id} entry={entry} />
          ))}
        </section>
      ))}
    </div>
  );
}

function ActivityRow({ entry }: { entry: ActivityEntry }) {
  const state = STATE[entry.state];
  const Icon = state.icon;
  const { itemId } = entry;
  return (
    <button
      type="button"
      disabled={!itemId}
      onClick={() => {
        if (itemId) revealItem(itemId);
      }}
      className="group flex w-full items-start gap-3 rounded-md px-3 py-2 text-left transition-colors duration-quick ease-out enabled:hover:bg-elevated"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-primary transition-colors duration-quick ease-out group-enabled:group-hover:bg-active">
        {entry.app ? (
          <BotAppMark app={entry.app} />
        ) : (
          <Icon className={cn('size-icon-md', state.iconTone)} aria-hidden="true" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-strong text-primary">{entry.title}</span>
        <span className="line-clamp-2 text-caption text-muted">
          <span className={state.tone}>{state.label}</span> · {entry.detail}
        </span>
      </span>
    </button>
  );
}
