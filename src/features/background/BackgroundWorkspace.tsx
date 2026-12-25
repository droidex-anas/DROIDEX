import { useMemo, useState } from 'react';
import { Background, Sleep, SquareTerminal } from '@droidex/icons';
import ChatPullRequestCard from '../../components/ChatPullRequestCard';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Row } from '../../components/ui/Row';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { useRelativeTimeNow } from '../../hooks/useRelativeTimeNow';
import { useSecondClock } from '../../hooks/useSecondClock';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { isWorkingAgent } from '../../lib/childSessions';
import { openBrowser, stopAgentProcess } from '../../lib/commands';
import { sessionIsLive } from '../../lib/sessions';
import { formatRelativeTime } from '../../lib/time';
import { formatDuration } from '../../lib/tools';
import { canonicalPrUrl, type AgentProcess, type TranscriptEvent } from '@droidex/protocol';
import {
  backgroundWatches,
  droidWatches,
  finishedCommands,
  processKey,
  type FinishedCommand,
} from './backgroundActivity';
import { ProcessRow } from './ProcessRow';

/* The Background tab of the utility panel: what a chat left running after its
   turn, and the commands it has already finished. While the chat sleeps on
   agents it started, a row says so, so a quiet chat never reads as a stopped
   one. The pull requests Auto-fix or Droid's own watch is on for show their
   cards here as well as in the chat. */

const EARLIER_FOLD = 8;
const STOP_SETTLE_MS = 10_000;
const NO_PROCESSES: AgentProcess[] = [];
const NO_EVENTS: TranscriptEvent[] = [];

export function BackgroundWorkspace({ appSessionId }: { appSessionId: string }) {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector((current) => {
    const session = Object.hasOwn(current.sessions, appSessionId)
      ? current.sessions[appSessionId]
      : undefined;
    const children = Object.hasOwn(current.childSessions, appSessionId)
      ? Object.values(current.childSessions[appSessionId])
      : [];
    return {
      processes: current.agentProcesses[appSessionId] ?? NO_PROCESSES,
      transcript: current.transcripts[appSessionId] ?? NO_EVENTS,
      // An idle chat with agents still working is asleep: DROIDEX wakes it
      // when the last of them settles.
      sleepingOnAgents:
        session !== undefined && !sessionIsLive(session)
          ? children.filter((child) => isWorkingAgent(child, false)).length
          : 0,
      // A string, so an unchanged list re-renders nothing.
      watched: [
        ...backgroundWatches(current, appSessionId).map(({ prUrl }) => prUrl),
        ...droidWatches(current, appSessionId)
          .map(({ url }) => canonicalPrUrl(url))
          .reverse(),
      ].join(' '),
    };
  }, shallowEqual);
  const { processes, transcript, sleepingOnAgents, watched } = state;
  const prUrls = watched ? [...new Set(watched.split(' '))] : [];
  const now = useSecondClock(processes.length > 0);
  const earlier = useMemo(() => finishedCommands(transcript, processes), [transcript, processes]);
  // When each process was asked to stop. The bridge reports no outcome, so a
  // stop that has not taken the process away by STOP_SETTLE_MS can be retried.
  const [stopRequests, setStopRequests] = useState<ReadonlyMap<string, number>>(new Map());
  const isStopping = (process: AgentProcess) => {
    const requestedAt = stopRequests.get(processKey(process));
    return requestedAt !== undefined && now - requestedAt < STOP_SETTLE_MS;
  };

  const stop = (process: AgentProcess) => {
    setStopRequests((current) => new Map(current).set(processKey(process), Date.now()));
    stopAgentProcess(appSessionId, process.pid, process.managedId);
  };
  const openPort = (port: number) => {
    dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'browser', appSessionId });
    openBrowser({ appSessionId, url: `http://localhost:${String(port)}` });
  };
  const isEmpty =
    processes.length === 0 && earlier.length === 0 && sleepingOnAgents === 0 && !watched;

  return (
    <div
      data-testid="background-workspace"
      className="h-full min-h-0 overflow-y-auto pb-4 pl-2 pr-0.5"
    >
      {isEmpty && (
        <EmptyState
          icon={Background}
          title="Nothing in the background"
          description="Commands the agent runs in this chat show up here."
        />
      )}
      {sleepingOnAgents > 0 && (
        <section aria-label="Agent status" className="pt-2">
          <Row
            icon={<Sleep className="size-icon-md" />}
            label={`Waiting on ${String(sleepingOnAgents)} ${sleepingOnAgents === 1 ? 'agent' : 'agents'}`}
            value={sleepingOnAgents === 1 ? 'Wakes when it finishes' : 'Wakes when they finish'}
            title="This chat wakes itself. Open Subagents"
            onClick={() => {
              dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'agents', appSessionId, agentId: null });
            }}
          />
        </section>
      )}
      {prUrls.length > 0 && (
        <div className="space-y-2 px-3 pt-3">
          {prUrls.map((url) => (
            <ChatPullRequestCard key={url} appSessionId={appSessionId} url={url} />
          ))}
        </div>
      )}
      {processes.length > 0 && (
        <section aria-label="Running">
          <SectionHeader
            inset
            title="Running"
            action={
              processes.length > 1 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="-mr-2.5"
                  onClick={() => {
                    for (const process of processes) stop(process);
                  }}
                >
                  Stop all
                </Button>
              )
            }
          />
          {processes.map((process) => (
            <ProcessRow
              key={processKey(process)}
              process={process}
              onOpenPort={openPort}
              controls={{
                elapsedMs: now - process.startedAt,
                stopping: isStopping(process),
                onStop: () => {
                  stop(process);
                },
              }}
            />
          ))}
        </section>
      )}
      {earlier.length > 0 && <EarlierCommands commands={earlier} />}
    </div>
  );
}

const OUTCOME = {
  succeeded: { ran: 'Finished in', word: undefined },
  failed: { ran: 'Failed after', word: <span className="text-danger">Failed</span> },
  interrupted: { ran: 'Interrupted after', word: 'Interrupted' },
} as const;

function EarlierCommands({ commands }: { commands: FinishedCommand[] }) {
  const now = useRelativeTimeNow();
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? commands : commands.slice(0, EARLIER_FOLD);
  return (
    <section aria-label="Earlier">
      <SectionHeader inset title="Earlier" />
      {shown.map((command) => {
        const { ran, word } = OUTCOME[command.outcome];
        return (
          <Row
            key={command.id}
            data-testid="background-earlier"
            icon={<SquareTerminal className="size-icon-md" />}
            label={command.command}
            title={`${command.command} · ${ran} ${formatDuration(command.durationMs)}`}
            meta={word}
            trailing={
              <span className="w-8 shrink-0 text-right text-caption tabular-nums text-muted">
                {formatRelativeTime(command.endedAt, now)}
              </span>
            }
          />
        );
      })}
      {commands.length > EARLIER_FOLD && (
        <Row
          icon={null}
          label={showAll ? 'Show less' : `Show ${String(commands.length - EARLIER_FOLD)} more`}
          labelClassName="tabular-nums"
          aria-expanded={showAll}
          onClick={() => {
            setShowAll((current) => !current);
          }}
        />
      )}
    </section>
  );
}
