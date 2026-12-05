import { useMemo } from 'react';
import { ChevronRight, Spinner } from '@droidex/icons';
import { useStoreApi, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { projectForSession } from '../../lib/projectThreads';
import { toolArgString } from '../../lib/tools';
import { utilityToolShown } from '../../lib/utilityPanel';
import { DROID_PROFILES, type TranscriptEvent } from '@droidex/protocol';
import { AccountMark } from '../providers/AccountMark';
import { threadRows, type ThreadRow } from './threadBoard';
import { plural } from './threadGreeting';
import { spawnedThread, type SpawnedChat } from './threadToolNames';
import { useThreadSignals } from './useProjectBoard';

/* The threads a chat started, shown where it started them: one card that
   names each thread, what it is doing now, and opens it. No tool rows: a spawn
   is the chat bringing someone in, not a call to read. A chat started with
   reportBack false reads the same way, but it is an ordinary sidebar chat, so
   it has no thread row to follow. */

const WORDS = {
  thread: { starting: 'Starting agent', started: 'Agent', openTitle: 'Open this agent' },
  chat: { starting: 'Starting chat', started: 'Chat', openTitle: 'Open this chat' },
} as const;

type SpawnKind = keyof typeof WORDS;

export interface ThreadSpawn {
  call: TranscriptEvent;
  result?: TranscriptEvent;
}

export function ThreadSpawnCard({
  spawns,
  sessionLive,
}: {
  spawns: readonly ThreadSpawn[];
  /** Whether the conversation that spawned them is still running. */
  sessionLive: boolean;
}) {
  return (
    <div data-testid="thread-spawn-card">
      <p className="pb-1.5 pl-1 text-label tabular-nums text-muted">
        Started {startedCount(spawns)}
      </p>
      <div className="max-w-xl rounded-xl bg-surface/40 p-1">
        {spawns.map(({ call, result }) => (
          <ThreadSpawnLine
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

export function ThreadSpawnLine({
  call,
  result,
  sessionLive,
}: ThreadSpawn & { sessionLive: boolean }) {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const spawned = spawnedThread(result?.text);
  const words = WORDS[spawnKind(call, spawned)];
  const row = useThreadRow(spawned);
  const title = row?.title ?? spawned?.title ?? stringArg(call, 'title') ?? words.started;
  // A turn interrupted mid-spawn never gets a result, so "starting" has to end
  // when the conversation does rather than shimmer for good.
  const starting = result === undefined && sessionLive;
  const live = row?.live === true || starting;
  const requestedProfile = DROID_PROFILES.find((profile) => profile === stringArg(call, 'profile'));
  const droidProfile =
    row?.droidProfile ?? spawned?.droidProfile ?? (starting ? requestedProfile : undefined);
  // A fork copies a lead's transcript but not its place in the project, so its
  // Agents panel has nothing to show; from there a thread opens on its own.
  const sameProject = useStoreSelector((state) => {
    if (!spawned?.reportBack) return false;
    const project = projectForSession(state.projects, spawned.id);
    return (
      project !== undefined &&
      project === projectForSession(state.projects, state.activeAppSessionId)
    );
  });
  const openSpawned = () => {
    if (!spawned) return;
    // A queued thread has no chat yet, so the Agents panel shows its place in line.
    if (sameProject && row?.status === 'queued') {
      dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'threads' });
      return;
    }
    // The Agents panel belongs to each chat, so an open one comes along.
    const { utilityPanels, activeAppSessionId } = store.getState();
    const agentsOpen = utilityToolShown(utilityPanels, activeAppSessionId, 'threads');
    dispatch({ type: 'SET_ACTIVE_SESSION', id: spawned.id });
    if (sameProject && agentsOpen)
      dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'threads', appSessionId: spawned.id });
  };
  const detail = starting
    ? words.starting
    : (row?.detail ?? stringArg(call, 'prompt') ?? words.started);

  return (
    <button
      type="button"
      data-testid="thread-spawn-line"
      disabled={!spawned}
      onClick={openSpawned}
      title={words.openTitle}
      className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors enabled:hover:bg-elevated/50"
    >
      <span className="flex w-3.5 shrink-0 items-center justify-center">
        {live ? (
          <Spinner
            aria-label="working"
            className="size-icon-sm text-primary motion-safe:animate-spin-slow"
          />
        ) : (
          <ActivityStatusGlyph status={row?.status ?? 'ready'} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-strong text-primary">{title}</span>
        <span
          className={`mt-0.5 block truncate text-caption ${
            live ? 'shimmer-text font-medium' : 'text-muted'
          }`}
        >
          {detail}
        </span>
      </span>
      <AccountMark profile={droidProfile} />
      <ChevronRight
        aria-hidden="true"
        className="size-icon-sm shrink-0 text-muted transition-colors group-enabled:group-hover:text-primary"
      />
    </button>
  );
}

/** "3 agents", or "2 chats" when none reports back; a mix is conversations. */
function startedCount(spawns: readonly ThreadSpawn[]): string {
  const kinds = spawns.map(({ call, result }) => spawnKind(call, spawnedThread(result?.text)));
  if (kinds.every((kind) => kind === 'thread')) return plural(spawns.length, 'agent', 'agents');
  if (kinds.every((kind) => kind === 'chat')) return plural(spawns.length, 'chat', 'chats');
  return plural(spawns.length, 'conversation', 'conversations');
}

const NO_THREADS: readonly string[] = [];

/* The row the Agents panel shows for this thread, so both read the same. It
   reads only this thread's own digest: the line sits in the chat that spawned
   it, and a board-wide read would redraw it on every token that chat streams.
   A sidebar chat has no row, so it reads nothing. */
function useThreadRow(spawned: SpawnedChat | null): ThreadRow | undefined {
  const appSessionId = spawned?.reportBack ? spawned.id : undefined;
  const project = useStoreSelector((state) => projectForSession(state.projects, appSessionId));
  const signals = useThreadSignals(
    useMemo(() => (appSessionId ? [appSessionId] : NO_THREADS), [appSessionId]),
  );
  return useMemo(
    () => project && threadRows(project, signals).find((row) => row.appSessionId === appSessionId),
    [project, signals, appSessionId],
  );
}

/* Until the spawn settles, the call's own reportBack argument says which kind
   it starts. */
function spawnKind(call: TranscriptEvent, spawned: SpawnedChat | null): SpawnKind {
  if (spawned) return spawned.reportBack ? 'thread' : 'chat';
  const args = call.toolArgs;
  const asksForChat =
    typeof args === 'object' && args !== null && 'reportBack' in args && args.reportBack === false;
  return asksForChat ? 'chat' : 'thread';
}

function stringArg(call: TranscriptEvent, key: string): string | undefined {
  const value = toolArgString(call.toolArgs, key)?.trim();
  return value === '' ? undefined : value;
}
