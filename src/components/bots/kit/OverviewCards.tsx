// The wider view: a goal and its proof, the apps and plans the bot works with,
// and the small notes that sit between messages.

import type { ReactNode } from 'react';
import type { BotLook, BotMood } from '@droidex/protocol';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import type { IconComponent } from '@droidex/icons';
import { BotAppMark } from '../BotAppMark';
import { BotAvatar } from '../BotAvatar';
import { BotCard, BotCardActions, BotCardHeader, BotCardRow } from './BotCard';
import { APP_NAMES, type BotApp } from './botApps';
import { MoodMark } from './MoodMark';
import type { BotCriterion, GoalView } from './contract';
import { COMMITMENT_STATUS, EVIDENCE_STATUS, STATUS, StatusIcon } from './status';

/** One thing the bot promised you: what done means, what proves each part, and what's in the way. */
export function GoalCard({
  title,
  status,
  criteria,
  blocker,
  onPause,
  onResume,
  onCancel,
}: GoalView & {
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
}) {
  const { label, tone } = STATUS[COMMITMENT_STATUS[status]];
  const over = status === 'verified' || status === 'failed' || status === 'cancelled';
  return (
    <BotCard label={title}>
      <BotCardHeader
        title={<span className="font-medium text-primary">{title}</span>}
        meta={<Badge tone={tone}>{label}</Badge>}
      />
      {criteria.map((criterion) => (
        <CriterionRow key={criterion.id} criterion={criterion} />
      ))}
      {blocker && (
        <p className="mx-5 my-2 text-pretty rounded-lg bg-warning-soft px-3.5 py-2.5 text-prose text-warning">
          {blocker}
        </p>
      )}
      {!over && (
        <BotCardActions>
          {status === 'paused' ? (
            <Button onClick={onResume}>Resume</Button>
          ) : (
            <Button onClick={onPause}>Pause</Button>
          )}
          <Button variant="ghost" onClick={onCancel}>
            Cancel goal
          </Button>
        </BotCardActions>
      )}
    </BotCard>
  );
}

/** One part of what done means, and what proves it. */
export function CriterionRow({ criterion }: { criterion: BotCriterion }) {
  return (
    <BotCardRow
      leading={
        // As wide as a tile, so its words line up with the cards around it.
        <span className="flex size-control-md shrink-0 items-center justify-center">
          <StatusIcon status={EVIDENCE_STATUS[criterion.state]} />
        </span>
      }
      title={<span className="line-clamp-3 whitespace-normal">{criterion.text}</span>}
      detail={criterion.fact}
      muted={criterion.state === 'missing'}
    />
  );
}

export type ConnectionState = 'connected' | 'connecting' | 'off';

/** An app the bot can use, connected once, in place. */
function ConnectionRow({
  app,
  state,
  onConnect,
}: {
  app: BotApp;
  state: ConnectionState;
  onConnect: () => void;
}) {
  const name = APP_NAMES[app];
  return (
    <BotCardRow
      leading={<BotAppMark app={app} className={state === 'off' ? 'text-muted' : 'text-primary'} />}
      title={name}
      muted={state === 'off'}
      trailing={
        state === 'connected' ? (
          <span className="flex h-control-sm items-center text-body text-muted">Connected</span>
        ) : (
          <Button
            size="sm"
            loading={state === 'connecting'}
            aria-label={`Set up ${name}`}
            onClick={onConnect}
          >
            Set up
          </Button>
        )
      }
    />
  );
}

export function ConnectionsCard({
  apps,
  onConnect,
}: {
  apps: { app: BotApp; state: ConnectionState }[];
  onConnect: (app: BotApp) => void;
}) {
  return (
    <BotCard label="Can use">
      <BotCardHeader title="Can use" />
      {apps.map(({ app, state }) => (
        <ConnectionRow
          key={app}
          app={app}
          state={state}
          onConnect={() => {
            onConnect(app);
          }}
        />
      ))}
    </BotCard>
  );
}

/** A line between messages that nobody said: what was saved, connected or changed. */
export function ThreadNote({ icon: Icon, children }: { icon: IconComponent; children: ReactNode }) {
  return (
    <p className="mx-auto flex w-fit items-center gap-2 rounded-full bg-elevated px-3 py-1 text-label text-secondary">
      <Icon className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
      {children}
    </p>
  );
}

/** A bot's text while you are elsewhere in the app: its face, its name, what it said. */
export function BotNotification({
  name,
  look,
  mood,
  text,
  onOpen,
}: {
  name: string;
  look: BotLook;
  mood: BotMood;
  text: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-80 max-w-full items-start gap-3 rounded-lg bg-raised p-4 text-left shadow-lg transition-colors duration-quick ease-out hover:bg-raised-hover"
    >
      <BotAvatar look={look} mood={mood} size={36} cutout="var(--raised)" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-prose font-medium text-primary">{name}</span>
        <span className="mt-0.5 line-clamp-3 text-body text-secondary">{text}</span>
      </span>
    </button>
  );
}

/** A bot in a list of chats: its face, its last words, and when. */
export function BotListRow({
  name,
  look,
  mood,
  preview,
  time,
  active = false,
  onOpen,
}: {
  name: string;
  look: BotLook;
  mood: BotMood;
  preview: string;
  time: string;
  active?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={active || undefined}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors duration-quick ease-out',
        active ? 'bg-active' : 'hover:bg-elevated',
      )}
    >
      <BotAvatar look={look} mood={mood} size={36} badge={false} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-prose font-medium text-primary">
            {name}
          </span>
          <span className="shrink-0 text-caption tabular-nums text-muted">{time}</span>
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-body text-muted">{preview}</span>
          <MoodMark mood={mood} />
        </span>
      </span>
    </button>
  );
}
