import { useMemo } from 'react';
import type { ProjectView, ProjectWorkerView, SessionSummary } from '@droidex/protocol';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { sessionIsLive } from '../../lib/sessions';
import { AutoFixPr } from '../../components/AutoFixPr';
import PermissionInline from '../../components/PermissionInline';
import PromptInput from '../../components/PromptInput';
import { SessionFeed } from './SessionFeed';
import { findWorker, workerAgent } from './projectNames';
import { workerStatus } from './statusWords';
import { PullRequestChip, SharedWorktreeMark, StatusWithHarness } from './TaskBadges';
import { unreadable } from './waitingEntries';
import { workerPullRequest } from './workerPullRequest';

/* One worker's conversation in the panel, with its own composer: the user can
   write to the worker, change its model or answer its requests here. The
   panel's header names the task and leads back. */
export function WorkerDetail({
  project,
  worker,
  onOpenHandoff,
}: {
  project: ProjectView;
  worker: ProjectWorkerView;
  onOpenHandoff: () => void;
}) {
  const { appSessionId } = worker;
  // An archived Project drops its Auto-fix PR watches.
  const archived = project.archivedAt !== undefined;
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
  const harness = session?.provider ?? worker.harness;
  const sharedWith = worker.sharedWorktreeFrom
    ? findWorker(project, worker.sharedWorktreeFrom)?.worker
    : undefined;
  const readable = useStoreSelector((state) => {
    const request = appSessionId ? state.pendingPermissions[appSessionId]?.[0] : undefined;
    return !request || !unreadable(request);
  });

  return (
    <div data-testid="project-worker-detail" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-4 pb-3 text-caption text-muted">
        <StatusWithHarness
          status={workerStatus(worker)}
          provider={harness}
          modelId={session?.modelId ?? worker.modelId}
        />
        {sharedWith && <SharedWorktreeMark from={workerAgent(sharedWith)} />}
        <span className="flex-1" />
        {worker.state === 'done' && (
          <button
            type="button"
            onClick={onOpenHandoff}
            className="rounded-sm text-label text-secondary underline-offset-2 transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            Open handoff
          </button>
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
          placeholder={`Message ${worker.title}`}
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
