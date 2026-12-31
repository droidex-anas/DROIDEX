import { lazy, Suspense } from 'react';
import { ChevronRight } from '@droidex/icons';
import { DROID_PROFILES, type SessionSummary, type TranscriptEvent } from '@droidex/protocol';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { AccountMark } from '../../features/providers/AccountMark';
import { firstLine } from '../../lib/firstLine';
import { digestTranscriptMemo } from '../../lib/activityDigest';
import {
  ACTIVITY_LABELS,
  chatActivitySignals,
  sessionActivityStatus,
  type ActivityStatus,
} from '../../lib/sidebarActivity';
import { splitToolName } from '../../lib/toolNames';
import { isTeammateSaveCall, spawnedChat, toolArgString, type SpawnedChat } from '../../lib/tools';
import { ActivityStatusGlyph, type GlyphStatus } from '../ActivityStatusGlyph';

const TeammateMessage = lazy(() => import('../../features/teammates/TeammateMessage'));

/* The chats a chat started, shown where it started them: one card that names
   each chat, what it is doing now, and opens it. No tool rows: a spawn is the
   chat bringing someone in, not a call to read. A chat that reports back reads
   as an agent; one that does not is an ordinary sidebar chat. */

const WORDS = {
  agent: {
    starting: 'Starting agent',
    waiting: 'Waiting to start',
    started: 'Agent',
    openTitle: 'Open this agent',
  },
  chat: {
    starting: 'Starting chat',
    waiting: 'Waiting to start',
    started: 'Chat',
    openTitle: 'Open this chat',
  },
} as const;

type SpawnKind = keyof typeof WORDS;

// Statuses that ask for something, named on the line instead of the latest words.
const NAMED: ReadonlySet<ActivityStatus> = new Set([
  'approval',
  'input',
  'plan',
  'reports',
  'failed',
  'interrupted',
]);

// The sidebar's settle and reopen marks are its own view; a card reads none.
const NO_PREFERENCES = { settled: {}, reopened: [] };

export interface Spawn {
  call: TranscriptEvent;
  result?: TranscriptEvent;
}

interface SpawnsProps {
  spawns: readonly Spawn[];
  /** Whether the conversation that started them is still running. */
  sessionLive: boolean;
}

/** A teammate is someone the user knows, so its start reads as a message from it. */
export function SpawnCard({ spawns, sessionLive }: SpawnsProps) {
  const isTeammate = ({ call }: Spawn) =>
    isTeammateSaveCall(call) || stringArg(call, 'teammate') !== undefined;
  const chats = spawns.filter((spawn) => !isTeammate(spawn));
  return (
    <>
      {spawns.filter(isTeammate).map((spawn) => (
        <Suspense
          key={spawn.call.id}
          // As tall as its first message, so nothing below it moves.
          fallback={<div className="h-16" aria-busy="true" />}
        >
          <TeammateMessage {...spawn} sessionLive={sessionLive} />
        </Suspense>
      ))}
      {chats.length > 0 && <ChatSpawns spawns={chats} sessionLive={sessionLive} />}
    </>
  );
}

function ChatSpawns({ spawns, sessionLive }: SpawnsProps) {
  // A start counts once its chat exists; the rest are still waiting for one.
  const waiting = useStoreSelector((state) => {
    const sessions: Partial<Record<string, SessionSummary>> = state.sessions;
    return spawns.filter(({ result }) => {
      if (!result) return sessionLive;
      const spawned = spawnedChat(result.text);
      return spawned?.waiting === true && !sessions[spawned.id];
    }).length;
  });
  // A call the turn ended before answering started nothing.
  const missing = sessionLive ? 0 : spawns.filter(({ result }) => !result).length;
  const started = spawns.length - waiting - missing;
  const heading = [
    started > 0 && `Started ${countOf(spawns, started)}`,
    waiting > 0 &&
      (started > 0 ? `${String(waiting)} waiting` : `Starting ${countOf(spawns, waiting)}`),
    missing > 0 &&
      (started + waiting > 0
        ? `${String(missing)} didn't start`
        : `${countOf(spawns, missing)} didn't start`),
  ];
  return (
    <div data-testid="spawn-card">
      <p className="pb-1.5 pl-1 text-label tabular-nums text-muted">
        {heading.filter(Boolean).join(' · ')}
      </p>
      <div className="max-w-xl rounded-xl bg-surface/40 p-1">
        {spawns.map(({ call, result }) => (
          <SpawnLine
            key={call.id}
            call={call}
            sessionLive={sessionLive}
            {...(result ? { result } : {})}
          />
        ))}
      </div>
    </div>
  );
}

function SpawnLine({ call, result, sessionLive }: Spawn & { sessionLive: boolean }) {
  const dispatch = useStoreDispatch();
  const spawned = spawnedChat(result?.text);
  const id = spawned?.id;
  const words = WORDS[spawnKind(call, spawned)];
  // A chat the store no longer has (deleted, or another profile's) reads as started.
  const session = useStoreSelector((state) => {
    const sessions: Partial<Record<string, SessionSummary>> = state.sessions;
    return id ? sessions[id] : undefined;
  });
  // The same status the sidebar shows for that chat, from the store it keeps.
  const status = useStoreSelector((state) =>
    session
      ? sessionActivityStatus(session, chatActivitySignals(session, state, NO_PREFERENCES))
      : undefined,
  );
  // What it is doing or last said, while its transcript is in the store.
  const latest = useStoreSelector((state) => {
    const events = id ? state.transcripts[id] : undefined;
    const digest = events ? digestTranscriptMemo(events) : null;
    return digest?.activity ?? digest?.snippet;
  });
  // A turn interrupted mid-spawn never gets a result, so "starting" has to end
  // when the conversation does rather than shimmer for good.
  const starting = result === undefined && sessionLive;
  // Accepted but not admitted yet: it opens once its chat exists.
  const queued = spawned?.waiting === true && !session;
  const requested = DROID_PROFILES.find((known) => known === stringArg(call, 'profile'));
  const prompt = stringArg(call, 'prompt');
  let detail = [latest, firstLine(prompt ?? '')].find(Boolean) ?? words.started;
  if (status && NAMED.has(status)) detail = ACTIVITY_LABELS[status];
  const unstarted = result === undefined && !sessionLive;
  if (unstarted) detail = "Didn't start";
  if (queued) detail = words.waiting;
  let glyph: GlyphStatus = status ?? 'ready';
  if (queued) glyph = 'queued';
  if (unstarted) glyph = 'interrupted';
  if (starting) {
    glyph = 'working';
    detail = words.starting;
  }

  return (
    <button
      type="button"
      data-testid="spawn-line"
      disabled={status === undefined}
      onClick={() => {
        if (id) dispatch({ type: 'SET_ACTIVE_SESSION', id });
      }}
      title={words.openTitle}
      className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors enabled:hover:bg-elevated/50"
    >
      <span className="flex w-3.5 shrink-0 items-center justify-center">
        <ActivityStatusGlyph status={glyph} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-strong text-primary">
          {session?.title ?? spawned?.title ?? stringArg(call, 'title') ?? words.started}
        </span>
        <span
          title={prompt}
          className={`mt-0.5 block truncate text-caption ${
            glyph === 'working' ? 'shimmer-text font-medium' : 'text-muted'
          }`}
        >
          {detail}
        </span>
      </span>
      <AccountMark profile={session?.droidProfile ?? (starting ? requested : undefined)} />
      <ChevronRight
        aria-hidden="true"
        className="size-icon-sm shrink-0 text-muted transition-colors group-enabled:group-hover:text-primary"
      />
    </button>
  );
}

/** "3 agents", or "2 chats" when none reports back; a mix is conversations. */
function countOf(spawns: readonly Spawn[], n: number): string {
  const kinds = spawns.map(({ call, result }) => spawnKind(call, spawnedChat(result?.text)));
  if (kinds.every((kind) => kind === 'agent'))
    return `${String(n)} ${n === 1 ? 'agent' : 'agents'}`;
  if (kinds.every((kind) => kind === 'chat')) return `${String(n)} ${n === 1 ? 'chat' : 'chats'}`;
  return `${String(n)} ${n === 1 ? 'conversation' : 'conversations'}`;
}

/* Until the spawn settles, the call's own argument says which kind it starts:
   session_start reports back only when asked, thread_spawn unless told not to. */
function spawnKind(call: TranscriptEvent, spawned: SpawnedChat | null): SpawnKind {
  if (spawned) return spawned.reportBack ? 'agent' : 'chat';
  const args = call.toolArgs as Record<string, unknown> | undefined;
  const asked = args?.report_back ?? args?.reportBack;
  const legacy = splitToolName(call.toolName ?? '').tool === 'thread_spawn';
  return asked === true || (legacy && asked !== false) ? 'agent' : 'chat';
}

function stringArg(call: TranscriptEvent, key: string): string | undefined {
  const value = toolArgString(call.toolArgs, key)?.trim();
  return value === '' ? undefined : value;
}
