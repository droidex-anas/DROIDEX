import { useEffect, useRef } from 'react';
import { ArrowLeft, CircleCheck } from '@droidex/icons';
import type {
  ProjectPlanTask,
  ProjectTaskView,
  ProjectWorkerView,
  SessionSummary,
} from '@droidex/protocol';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import PromptInput from '../../components/PromptInput';
import { Button } from '../../components/ui/Button';
import { PanelHeader } from '../../components/ui/PanelHeader';
import { SessionFeed } from './SessionFeed';
import { PullRequestChip, SharedWorktreeMark, StateBadge, WorkerHarness } from './TaskBadges';

/* One worker's conversation in the panel, with its own composer: the user can
   write to the worker, change its model or answer its requests here. */
export function WorkerDetail({
  task,
  worker,
  planTask,
  onBack,
  onOpenFile,
}: {
  task: ProjectTaskView;
  worker: ProjectWorkerView;
  planTask: ProjectPlanTask | undefined;
  onBack: () => void;
  onOpenFile: (path: string) => void;
}) {
  const backRef = useRef<HTMLButtonElement>(null);
  const { appSessionId } = worker;
  const session = useStoreSelector((state): SessionSummary | undefined => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    return appSessionId ? sessions[appSessionId] : undefined;
  });

  useEffect(() => {
    backRef.current?.focus({ preventScroll: true });
  }, []);

  const handoff = `tasks/${task.id}/workers/${worker.id}/HANDOFF.md`;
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
        <StateBadge state={worker.state} />
        {worker.pullRequestUrl && <PullRequestChip url={worker.pullRequestUrl} />}
      </PanelHeader>
      <div className="flex min-w-0 shrink-0 items-center gap-3 px-3 pb-2">
        <span className="shrink-0 text-caption text-muted">
          {worker.id} · {worker.label}
        </span>
        <WorkerHarness
          provider={session?.provider ?? worker.harness}
          modelId={session?.modelId ?? worker.modelId}
        />
        {worker.sharedWorktreeFrom && <SharedWorktreeMark from={worker.sharedWorktreeFrom} />}
      </div>
      {session ? (
        <SessionFeed
          session={session}
          className="min-w-0 px-4 py-3"
          empty="This worker hasn't started yet."
        />
      ) : (
        <p className="flex-1 px-4 pt-6 text-center text-body text-muted">
          {appSessionId ? 'Loading worker…' : "This worker hasn't started yet."}
        </p>
      )}
      {worker.state === 'done' && (
        <div className="flex shrink-0 items-center gap-2 bg-surface px-4 py-3">
          <CircleCheck aria-hidden="true" className="size-icon-md shrink-0 text-success" />
          <p className="min-w-0 flex-1 break-words text-body text-secondary">
            {worker.id} is done. Its handoff is in{' '}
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
      )}
      {/* A finished worker's checkout is the lead's to verify; the sidecar refuses new turns too. */}
      {session && worker.state !== 'done' && worker.state !== 'stopped' && (
        <PromptInput
          appSessionId={session.appSessionId}
          compact
          placeholder={`Message ${worker.id}, the ${task.id} ${worker.label}`}
        />
      )}
    </div>
  );
}
