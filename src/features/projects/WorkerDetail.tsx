import { useCallback, useMemo } from 'react';
import type { ProjectView, ProjectWorkerView, SessionSummary } from '@droidex/protocol';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { sessionIsLive } from '../../lib/sessions';
import PermissionInline from '../../components/PermissionInline';
import PromptInput from '../../components/PromptInput';
import { SectionHeader } from '../../components/ui/SectionHeader';
import {
  handoffBody,
  handoffPath,
  handoffProse,
  handoffSaysMore,
  handoffText,
  parseHandoff,
} from './handoffFile';
import { ChatDraftContext, useEditChatDraft } from '../composer-drafts/chatDraft';
import { PanelSection, PanelText } from './PanelSection';
import { workerIsRunning } from './projectActivity';
import { readProjectFile } from './projectCommands';
import { SessionFeed } from './SessionFeed';
import { workerStatus } from './statusWords';
import { StatusWithHarness } from './TaskBadges';
import { useProjectRead } from './useProjectRead';
import { unreadable } from './waitingEntries';
import { ownCheckout, useWorkerCheckout } from './useWorkerCheckout';
import { WorkerChanges } from './WorkerChanges';
import { WorkerPullRequestCard } from './WorkerPullRequestCard';

/* One worker in the panel: where it stands, then its handoff, what it changed
   and its pull request, then its conversation with its own composer, where
   the user can write to it, change its model or answer its requests. The
   panel's header names it and leads back. */
export function WorkerDetail({
  project,
  taskId,
  worker,
  onOpenHandoff,
  onOpenFile,
}: {
  project: ProjectView;
  taskId: string;
  worker: ProjectWorkerView;
  onOpenHandoff: () => void;
  onOpenFile: (path: string) => void;
}) {
  const { appSessionId } = worker;
  // An archived Project drops its PR watches.
  const archived = project.archivedAt !== undefined;
  const session = useStoreSelector((state): SessionSummary | undefined => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    return appSessionId ? sessions[appSessionId] : undefined;
  });
  const takingTurn = useStoreSelector((state) => workerIsRunning(worker, state.sessions));
  // Only a running worker takes turns, a gated one included so its requests can
  // be answered here: a paused or queued one waits for a slot under the worker
  // cap, a finished one's checkout is the lead's to verify, and an archived
  // Project's chats no longer carry its tools.
  const running = !archived && (worker.state === 'working' || worker.state === 'waiting on you');
  // Auto-fix follows the sidecar's own targets: a running or done worker's PR.
  const watchable = running || (!archived && worker.state === 'done');
  const editDraft = useEditChatDraft(appSessionId ?? null);
  const parts = useMemo(() => (appSessionId ? [{ appSessionId }] : []), [appSessionId]);
  const harness = session?.provider ?? worker.harness;
  // The generic card allows a request that says nothing; the lead's chat offers only Deny for one.
  const readable = useStoreSelector((state) => {
    const request = appSessionId ? state.pendingPermissions[appSessionId]?.[0] : undefined;
    return !request || !unreadable(request);
  });
  const checkout = useWorkerCheckout(ownCheckout(session, worker));

  // Its handoff, changes and pull request, above its conversation in one scroll.
  const head = (
    <div className="flex flex-col px-2">
      <HandoffSummary
        project={project}
        path={handoffPath(taskId, worker.id)}
        onOpen={onOpenHandoff}
      />
      <WorkerChanges checkout={checkout} onOpenFile={onOpenFile} />
      <WorkerPullRequestCard worker={worker} cwd={session?.cwd} watchable={watchable} />
      <SectionHeader inset title="Conversation" />
    </div>
  );

  return (
    <div data-testid="project-worker-detail" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-5 pb-1 text-caption text-muted">
        <StatusWithHarness
          status={workerStatus(worker, takingTurn)}
          provider={harness}
          modelId={session?.modelId ?? worker.modelId}
        />
      </div>
      {session ? (
        <ChatDraftContext.Provider value={running ? editDraft : null}>
          <SessionFeed
            parts={parts}
            // Only a running worker shows a live cue, even while a last turn winds down.
            live={running && sessionIsLive(session)}
            cwd={session.cwd}
            compact
            className="min-w-0 px-5 pb-3"
            empty="This worker hasn't started yet."
            head={head}
          />
        </ChatDraftContext.Provider>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {head}
          <p className="px-5 py-1 text-body text-muted">
            {appSessionId ? 'Loading worker…' : "This worker hasn't started yet."}
          </p>
        </div>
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

/** The first lines of the handoff's summary; nothing until the worker has written one. */
function HandoffSummary({
  project,
  path,
  onOpen,
}: {
  project: ProjectView;
  path: string;
  onOpen: () => void;
}) {
  const read = useCallback((id: string) => readProjectFile(id, path), [path]);
  const file = useProjectRead(project.id, project.updatedAt, read);
  if (!file.value) return null;
  const handoff = parseHandoff(file.value.content);
  const written = handoff ? handoffText(handoff, 'summary') : handoffBody(file.value.content);
  // Three lines are too few to spend one on the gap between paragraphs.
  const summary = written && handoffProse(written).replace(/\n+/g, '\n');
  if (!summary && !(handoff && handoffSaysMore(handoff))) return null;
  return (
    <PanelSection
      title="Handoff"
      action={
        <button
          type="button"
          onClick={onOpen}
          className="-my-1.5 inline-flex h-control-sm items-center rounded-md text-label text-secondary underline-offset-2 transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          Open full
        </button>
      }
    >
      {summary && <PanelText clamped>{summary}</PanelText>}
    </PanelSection>
  );
}
