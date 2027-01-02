import { Square } from '@droidex/icons';
import type { BotLook, SessionSummary } from '@droidex/protocol';
import { OpensMark } from '../../components/bots/kit/BotCard';
import type { BotStatus } from '../../components/bots/kit/status';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { useStoreDispatch } from '../../hooks/useStore';
import { interruptSession } from '../../lib/commands';
import { capitalize } from '../../lib/reasoningEffort';
import { TeammateFace } from './TeammateFace';
import { useRunsModel } from './TeammateModelPicker';
import { MOOD } from './useStanding';

/**
 * A teammate at work for this chat, on one quiet line: what it does now, or that it
 * answered, and what it runs on. Opens where it works. Its answer is a message of its own.
 */
export function TeammateLine({
  name,
  look,
  job,
  status,
  says,
  chat,
  askedBy,
}: {
  name: string;
  look: BotLook | undefined;
  /** What it was given, when that is a piece of work and not a message. */
  job?: string;
  status: BotStatus;
  says: string;
  /** Where it works, once that is there. */
  chat: SessionSummary | undefined;
  /** The chat whose message it works on, when that is all Stop ends. */
  askedBy?: string | undefined;
}) {
  const dispatch = useStoreDispatch();
  const working = status === 'running' || status === 'needs-you';
  return (
    <div className="group relative -mx-2 h-control-md max-w-chat-card text-body [container-type:inline-size]">
      <button
        type="button"
        disabled={!chat}
        onClick={() => {
          if (chat) dispatch({ type: 'SET_ACTIVE_SESSION', id: chat.appSessionId });
        }}
        className="flex size-full min-w-0 items-center gap-2 rounded-md pl-2 pr-9 text-left text-muted transition-colors duration-quick ease-out enabled:hover:bg-elevated"
      >
        <span className="flex w-5 shrink-0">
          {look && <TeammateFace look={look} size={20} mood={MOOD[status] ?? 'idle'} />}
        </span>
        <span className="shrink-0 font-medium text-primary">{name}</span>
        {job && (
          <span title={job} className="min-w-0 max-w-48 truncate text-secondary">
            {job}
          </span>
        )}
        <span
          aria-live="polite"
          className={cn(
            'min-w-24 flex-1 truncate',
            status === 'running' && 'shimmer-text',
            status === 'needs-you' && 'text-warning',
            status === 'failed' && 'text-danger',
          )}
        >
          {says}
        </span>
        {chat && <RunsOn chat={chat} />}
      </button>
      <span className="pointer-events-none absolute inset-y-0 right-0.5 flex items-center">
        {chat && (
          <span
            className={cn(
              'absolute right-2 transition-opacity duration-quick ease-out',
              // Where nothing hovers, Stop stands in its place.
              working && 'hidden group-focus-within:opacity-0 group-hover:opacity-0 can-hover:flex',
            )}
          >
            <OpensMark />
          </span>
        )}
        {chat && working && (
          <StopTeammate
            name={name}
            chat={chat}
            askedBy={askedBy}
            className="group-focus-within:opacity-100"
          />
        )}
      </span>
    </div>
  );
}

/** The message field's stop, there on hover and focus. */
export function StopTeammate({
  name,
  chat,
  askedBy,
  className = '',
}: {
  name: string;
  chat: SessionSummary;
  askedBy?: string | undefined;
  className?: string;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      shape="round"
      icon={<Square className="size-icon-sm" fill="currentColor" strokeWidth={0} />}
      aria-label={`Stop ${name}`}
      title={`Stop ${name}`}
      onClick={() => {
        interruptSession(chat.appSessionId, askedBy);
      }}
      className={`touch-target pointer-events-auto transition-opacity focus-visible:opacity-100 can-hover:opacity-0 group-hover:opacity-100 ${className}`}
    />
  );
}

export function RunsOn({ chat }: { chat: SessionSummary }) {
  const { name, model } = useRunsModel(chat);
  const effort = chat.reasoningEffort ?? model?.defaultReasoningEffort;
  return (
    <span className="max-w-48 shrink-0 truncate [@container(max-width:419px)]:hidden">
      {effort ? `${name} · ${capitalize(effort)}` : name}
    </span>
  );
}
