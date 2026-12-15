import { useMemo } from 'react';
import type { ProjectTaskView, ProjectWorkerView, SessionSummary } from '@droidex/protocol';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { sessionIsLive } from '../../lib/sessions';
import { AutoFixPr } from '../../components/AutoFixPr';
import PermissionInline from '../../components/PermissionInline';
import PromptInput from '../../components/PromptInput';
import { Button } from '../../components/ui/Button';
import { SessionFeed } from './SessionFeed';
import { PullRequestChip, SharedWorktreeMark, StateWord, WorkerHarness } from './TaskBadges';
import { unreadable } from './waitingEntries';
import { workerPullRequest } from './workerPullRequest';

/* One worker's conversation in the panel, with its own composer: the user can
   write to the worker, change its model or answer its requests here. The
   panel's header names the task and leads back. */
export function WorkerDetail({
  task,
  worker,
  archived,
  onOpenHandoff,
}: {
  task: ProjectTaskView;
  worker: ProjectWorkerView;
  /** The Project is archived, which drops its Auto-fix PR watches. */
  archived: boolean;
  onOpenHandoff: () => void;
}) {
  const { appSessionId } = worker;
  const session = useStoreSelector((state): SessionSummary | undefined => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    return appSessionId ? sessions[appSessionId] : undefined;
  });
  // Only a running worker takes turns, a gated one included so its requests can
  // be answered here: a paused or queued one waits for a slot under the worker
  // cap, a finished one's checkout is the lead's to verify, and an archived
  // Project's chats no longer carry its tools.
  const running = !archived && (worker.state === 'working' || worker.state === 'waiting on you');
  // Auto-fix PR follows the sidecar's own targets: a running or done worker's PR.
  const watchable = running || (!archived && worker.state === 'done');
  const parts = useMemo(() => (appSessionId ? [{ appSessionId }] : []), [appSessionId]);
  // The generic card allows a request that says nothing; the lead's chat offers only Deny for one.
  const readable = useStoreSelector((state) => {
    const request = appSessionId ? state.pendingPermissions[appSessionId]?.[0] : undefined;
    return !request || !unreadable(request);
  });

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
        {session ? (
          <WorkerPullRequest
            appSessionId={session.appSessionId}
            url={worker.pullRequestUrl}
            watchable={watchable}
          />
        ) : (
          worker.pullRequestUrl && <PullRequestChip url={worker.pullRequestUrl} />
        )}
      </div>
      {session ? (
        <SessionFeed
          parts={parts}
          // Only a running worker shows a live cue, even while a last turn winds down.
          live={running && sessionIsLive(session)}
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
      {session && running && (
        <PromptInput
          appSessionId={session.appSessionId}
          compact
          placeholder={`Message ${worker.id}, the ${task.id} ${worker.label}`}
        />
      )}
      {/* A done worker takes no messages, but Auto-fix can still ask before it pushes. */}
      {session && watchable && !running && readable && (
        <div className="shrink-0 px-4">
          <PermissionInline appSessionId={session.appSessionId} />
        </div>
      )}
    </div>
  );
}

function WorkerPullRequest({
  appSessionId,
  url,
  watchable,
}: {
  appSessionId: string;
  url?: string;
  watchable: boolean;
}) {
  const metadata = useStoreSelector((state) => {
    const chats: Partial<AppState['chatMetadata']> = state.chatMetadata;
    return chats[appSessionId];
  });
  const watch = useStoreSelector((state) => {
    const watches: Partial<AppState['prAutoFixWatches']> = state.prAutoFixWatches;
    return watches[appSessionId];
  });
  const shown = workerPullRequest(url, metadata, watch);
  if (!shown) return null;
  if (watchable && shown.watchable)
    return <AutoFixPr surface="header" keepPr appSessionId={appSessionId} pr={shown.pr} />;
  return <PullRequestChip url={shown.pr.url} />;
}
