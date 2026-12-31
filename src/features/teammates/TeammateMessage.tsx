import type { ReactNode } from 'react';
import {
  canonicalPrUrl,
  type BotLook,
  type BotMood,
  type SessionSummary,
  type TranscriptEvent,
} from '@droidex/protocol';
import { BubbleShell } from '../../components/bots/chat/BotBubble';
import { OpensMark } from '../../components/bots/kit/BotCard';
import { StatusIcon, type BotStatus } from '../../components/bots/kit/status';
import { MessageBody } from '../../components/MessageBody';
import { ClampedBlock } from '../../components/transcript/ClampedBlock';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { savedTeammate, spawnedChat, toolArgString } from '../../lib/tools';
import { ChatReply } from './ChatReply';
import { useTeammates } from './client';
import { TeammateFace } from './TeammateFace';
import { sameChats, useStanding } from './useStanding';

const FACE_PX = 36;

const MOOD: Partial<Record<BotStatus, BotMood>> = {
  running: 'working',
  'needs-you': 'needs_you',
  failed: 'stuck',
};

/** A teammate this chat's agent started, made or changed, as a message from it. */
export default function TeammateMessage({
  call,
  result,
  sessionLive,
}: {
  call: TranscriptEvent;
  result?: TranscriptEvent;
  /** Whether the conversation that asked is still running. */
  sessionLive: boolean;
}) {
  const saved = savedTeammate(result?.text);
  if (saved) return <SavedMessage {...saved} />;
  return <StartedMessage call={call} result={result} sessionLive={sessionLive} />;
}

function SavedMessage({ id, isNew }: { id: string; isNew: boolean }) {
  const dispatch = useStoreDispatch();
  const loaded = useTeammates((all) => all.loaded);
  const teammate = useTeammates((all) => all.teammates).find((one) => one.id === id);
  if (!loaded) return <div className="h-16" aria-busy="true" />;
  if (!teammate) return <p className="text-body text-muted">This teammate was removed.</p>;
  const { name, about, look } = teammate;
  return (
    <Message
      name={name}
      look={look}
      title={about}
      onOpen={() => {
        dispatch({ type: 'OPEN_TEAMMATES', teammateId: id });
      }}
    >
      {isNew
        ? `Ready when you are. Tag me with @${name} in any chat.`
        : 'Got it, I’ll do it that way.'}
    </Message>
  );
}

function StartedMessage({
  call,
  result,
  sessionLive,
}: {
  call: TranscriptEvent;
  result?: TranscriptEvent;
  sessionLive: boolean;
}) {
  const spawned = spawnedChat(result?.text);
  const job = useStoreSelector(({ sessions }) =>
    spawned && Object.hasOwn(sessions, spawned.id) ? sessions[spawned.id] : undefined,
  );
  const asked = toolArgString(call.toolArgs, 'teammate')?.trim() ?? '';
  const saved = useTeammates((all) => all.teammates).find(
    ({ name }) => name.toLowerCase() === asked.toLowerCase(),
  );
  const starting = spawned ? spawned.waiting : !result && sessionLive;
  let missing = spawned ? 'No longer here' : "Didn't start";
  if (starting) missing = 'Starting…';
  return (
    <JobMessage
      job={job}
      teammate={job?.teammate ?? saved ?? { name: asked }}
      title={job?.title ?? spawned?.title ?? toolArgString(call.toolArgs, 'title')}
      starting={starting}
      missing={missing}
    />
  );
}

/** The teammates DROIDEX started when this chat opened the pull request, as messages from them. */
export function PullRequestTeammates({ appSessionId, url }: { appSessionId: string; url: string }) {
  const pullRequest = canonicalPrUrl(url);
  const jobs = useStoreSelector(
    ({ sessions }) =>
      Object.values(sessions).filter(
        ({ startedBy }) =>
          startedBy?.by === 'chat' &&
          startedBy.appSessionId === appSessionId &&
          startedBy.pullRequest === pullRequest,
      ),
    sameChats,
  );
  return jobs.map(
    (job) =>
      job.teammate && (
        <JobMessage key={job.appSessionId} job={job} teammate={job.teammate} title={job.title} />
      ),
  );
}

/** What a teammate is doing for this chat, then its answer, and the chats it started as replies. */
function JobMessage({
  job,
  teammate: { name, look },
  title,
  starting = false,
  missing = '',
}: {
  job: SessionSummary | undefined;
  teammate: { name: string; look?: BotLook };
  title: string | undefined;
  starting?: boolean;
  /** Said while there is no job to tell of. */
  missing?: string;
}) {
  const dispatch = useStoreDispatch();
  const { helpers, ...standing } = useStanding(job);
  const status = !job && starting ? 'running' : standing.status;
  const says = job ? standing.says : missing;

  return (
    <section aria-label={`${name}: ${title ?? ''}`} className="flex flex-col gap-2">
      <Message
        name={name}
        look={look}
        title={title}
        status={status}
        onOpen={
          job &&
          (() => {
            dispatch({ type: 'SET_ACTIVE_SESSION', id: job.appSessionId });
          })
        }
      >
        {status === 'done' ? (
          <ClampedBlock lines={8} fade="from-elevated via-elevated/90">
            <MessageBody text={says} live={false} />
          </ClampedBlock>
        ) : (
          <span className={`block truncate ${status === 'running' ? 'shimmer-text' : ''}`}>
            {says}
          </span>
        )}
      </Message>
      {helpers.map((helper) => (
        <div
          key={helper.appSessionId}
          className="flex max-w-bubble"
          style={{ paddingLeft: FACE_PX + 12 }}
        >
          <ChatReply chat={helper} />
        </div>
      ))}
    </section>
  );
}

/** A text from a teammate under its name, which opens what it is about. */
function Message({
  name,
  look,
  title,
  status,
  onOpen,
  children,
}: {
  name: string;
  look: BotLook | undefined;
  title: string | undefined;
  status?: BotStatus;
  onOpen: (() => void) | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex items-end gap-3">
      {look && (
        <TeammateFace look={look} size={FACE_PX} mood={(status && MOOD[status]) ?? 'idle'} />
      )}
      <div className="flex min-w-0 max-w-bubble flex-col items-start gap-1">
        <button
          type="button"
          disabled={!onOpen}
          onClick={onOpen}
          className="group/row flex max-w-full items-center gap-2 rounded-md pl-3.5 pr-1 text-left text-caption text-muted transition-colors duration-quick ease-out enabled:hover:text-primary"
        >
          <span className="shrink-0 font-medium text-secondary">{name}</span>
          <span className="min-w-0 truncate">{title}</span>
          {status && <StatusIcon status={status} />}
          {onOpen && <OpensMark />}
        </button>
        <BubbleShell
          from="bot"
          first
          last
          arriving={false}
          className="bot-prose max-w-full px-3.5 py-2 text-prose"
        >
          {children}
        </BubbleShell>
      </div>
    </div>
  );
}
