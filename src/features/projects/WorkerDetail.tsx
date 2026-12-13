import { useEffect, useRef } from 'react';
import { ArrowLeft, CircleCheck } from '@droidex/icons';
import type { ProjectPlanTask, ProjectTaskView, SessionSummary } from '@droidex/protocol';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { useFollowLatest } from '../../hooks/useFollowLatest';
import AskUserInline from '../../components/AskUserInline';
import PermissionInline from '../../components/PermissionInline';
import PlanApprovalInline from '../../components/PlanApprovalInline';
import { Button } from '../../components/ui/Button';
import { PanelHeader } from '../../components/ui/PanelHeader';
import { SessionFeed } from './SessionFeed';
import { PullRequestChip, TaskStateBadge, WorkerHarness } from './TaskBadges';

/* One worker's conversation, read in the panel. The user talks to workers
   through the lead, so there is no composer; a worker's own requests can
   still be answered here. */
export function WorkerDetail({
  task,
  planTask,
  onBack,
  onOpenFile,
}: {
  task: ProjectTaskView;
  planTask: ProjectPlanTask | undefined;
  onBack: () => void;
  onOpenFile: (path: string) => void;
}) {
  const backRef = useRef<HTMLButtonElement>(null);
  const follow = useFollowLatest();
  const appSessionId = task.workerAppSessionId;
  const session = useStoreSelector((state): SessionSummary | undefined => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    return appSessionId ? sessions[appSessionId] : undefined;
  });

  useEffect(() => {
    backRef.current?.focus({ preventScroll: true });
  }, []);

  const provider = session?.provider ?? planTask?.harness;
  const handoff = `tasks/${task.id}/HANDOFF.md`;
  return (
    <div data-testid="project-worker-detail" className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        className="pl-1.5"
        leading={
          <Button
            ref={backRef}
            variant="ghost"
            size="sm"
            icon={ArrowLeft}
            aria-label="Back to workers"
            onClick={onBack}
          />
        }
        title={planTask ? `${task.id} · ${planTask.title}` : task.id}
      >
        <TaskStateBadge state={task.state} />
        {task.pullRequestUrl && <PullRequestChip url={task.pullRequestUrl} />}
      </PanelHeader>
      {provider && (
        <div className="shrink-0 px-3 pb-2">
          <WorkerHarness provider={provider} modelId={session?.modelId} />
        </div>
      )}
      {session ? (
        <SessionFeed
          session={session}
          follow={follow}
          className="min-w-0 px-4 py-3"
          empty="This worker hasn't started yet."
        />
      ) : (
        <p className="flex-1 px-4 pt-6 text-center text-body text-muted">
          {appSessionId ? 'Loading worker…' : 'No worker has started on this task yet.'}
        </p>
      )}
      {task.state === 'done' ? (
        <div className="flex shrink-0 items-center gap-2 bg-surface px-4 py-3">
          <CircleCheck aria-hidden="true" className="size-icon-md shrink-0 text-success" />
          <p className="min-w-0 flex-1 text-body text-secondary">
            {task.id} is done. Its handoff is in{' '}
            <button
              type="button"
              className="inline-link rounded-xs text-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              onClick={() => {
                onOpenFile(handoff);
              }}
            >
              {handoff}
            </button>
            .
          </p>
        </div>
      ) : (
        appSessionId && (
          <div className="shrink-0 px-3 empty:hidden">
            <PlanApprovalInline appSessionId={appSessionId} />
            <PermissionInline appSessionId={appSessionId} />
            <AskUserInline appSessionId={appSessionId} className="mb-2.5" />
          </div>
        )
      )}
    </div>
  );
}
