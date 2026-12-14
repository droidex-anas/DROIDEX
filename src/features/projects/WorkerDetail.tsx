import { useMemo } from 'react';
import {
  githubPrUrl,
  type ProjectTaskView,
  type ProjectWorkerView,
  type SessionSummary,
} from '@droidex/protocol';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import type { ChatPullRequest } from '../../lib/chatMetadata';
import { sessionIsLive } from '../../lib/sessions';
import { AutoFixPr } from '../../components/AutoFixPr';
import PromptInput from '../../components/PromptInput';
import { Button } from '../../components/ui/Button';
import { SessionFeed } from './SessionFeed';
import {
  pullRequestNumber,
  PullRequestChip,
  SharedWorktreeMark,
  StateWord,
  WorkerHarness,
} from './TaskBadges';

/* One worker's conversation in the panel, with its own composer: the user can
   write to the worker, change its model or answer its requests here. The
   panel's header names the task and leads back. */
export function WorkerDetail({
  task,
  worker,
  onOpenHandoff,
}: {
  task: ProjectTaskView;
  worker: ProjectWorkerView;
  onOpenHandoff: () => void;
}) {
  const { appSessionId } = worker;
  const session = useStoreSelector((state): SessionSummary | undefined => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    return appSessionId ? sessions[appSessionId] : undefined;
  });
  const finished = worker.state === 'done' || worker.state === 'stopped';
  const parts = useMemo(() => (appSessionId ? [{ appSessionId }] : []), [appSessionId]);

  return (
    <div data-testid="project-worker-detail" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-4 pb-3 text-caption text-muted">
        <span className="shrink-0 text-secondary">
          {worker.id} · {worker.label}
        </span>
        <StateWord state={worker.state} />
        <WorkerHarness
          provider={session?.provider ?? worker.harness}
          modelId={session?.modelId ?? worker.modelId}
        />
        {worker.sharedWorktreeFrom && <SharedWorktreeMark from={worker.sharedWorktreeFrom} />}
        <span className="flex-1" />
        {worker.state === 'done' && (
          <Button variant="ghost" size="sm" className="-my-1" onClick={onOpenHandoff}>
            Handoff
          </Button>
        )}
        {/* A working worker's open PR takes Auto-fix PR, as any chat's does; a finished one's only links out. */}
        {worker.pullRequestUrl &&
          (session && !finished ? (
            <WorkerPullRequest appSessionId={session.appSessionId} url={worker.pullRequestUrl} />
          ) : (
            <PullRequestChip url={worker.pullRequestUrl} />
          ))}
      </div>
      {session ? (
        <SessionFeed
          parts={parts}
          // A finished worker shows no live cue, even while its last turn winds down.
          live={!finished && sessionIsLive(session)}
          cwd={session.cwd}
          compact
          className="min-w-0 px-4 pb-3"
          empty="This worker hasn't started yet."
        />
      ) : (
        <p className="flex-1 px-4 pt-3 text-center text-body text-muted">
          {appSessionId ? 'Loading worker…' : "This worker hasn't started yet."}
        </p>
      )}
      {/* A finished worker's checkout is the lead's to verify; the sidecar refuses new turns too. */}
      {session && !finished && (
        <PromptInput
          appSessionId={session.appSessionId}
          compact
          placeholder={`Message ${worker.id}, the ${task.id} ${worker.label}`}
        />
      )}
    </div>
  );
}

// The PR the worker reported, taken as open until its chat has read the PR's state.
function reportedPr(url: string) {
  const number = Number(pullRequestNumber(url));
  if (!Number.isInteger(number)) return undefined;
  return { url, number, state: 'OPEN', isDraft: false, checks: null };
}

function WorkerPullRequest({ appSessionId, url }: { appSessionId: string; url: string }) {
  const linked = useStoreSelector((state): ChatPullRequest | undefined => {
    const metadata: Partial<AppState['chatMetadata']> = state.chatMetadata;
    return metadata[appSessionId]?.pullRequests?.find((link) => link.url === url);
  });
  const pr = linked ?? reportedPr(url);
  if (pr?.state.toUpperCase() === 'OPEN' && githubPrUrl.test(pr.url))
    return <AutoFixPr surface="header" appSessionId={appSessionId} pr={pr} />;
  return <PullRequestChip url={url} />;
}
