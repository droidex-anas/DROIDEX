import { useContext, useState, type ReactNode } from 'react';
import {
  CircleAlert,
  CircleInfo,
  CirclePause,
  ShieldCheck,
  type IconComponent,
} from '@droidex/icons';
import type {
  PermissionOutcome,
  PermissionRequest,
  ProjectView,
  ProjectWaiting,
} from '@droidex/protocol';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { respondPermission } from '../../lib/commands';
import { CountBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { RowCaret } from '../../components/ui/Row';
import { answerProject } from './client';
import { ProjectTaskTitles } from './projectTaskTitles';
import { gatedRequests, workerPermissions } from './workerPermissions';

const LOOKS = {
  gate: { icon: ShieldCheck, iconClassName: 'text-warning', kind: 'Approval' },
  question: { icon: CircleInfo, iconClassName: 'text-muted', kind: 'Question' },
  failure: { icon: CircleAlert, iconClassName: 'text-danger', kind: 'Failed' },
  'wake-cap': { icon: CirclePause, iconClassName: 'text-muted', kind: 'Lead paused' },
} satisfies Record<
  ProjectWaiting['kind'],
  { icon: IconComponent; iconClassName: string; kind: string }
>;

// A gate or the wake cap takes one of two answers and never the user's own words.
const PAIRS: Partial<Record<ProjectWaiting['kind'], readonly [string, string]>> = {
  gate: ['Deny', 'Approve'],
  'wake-cap': ['Stop', 'Continue'],
};

interface WorkerPermission {
  taskId: string | undefined;
  workerId: string;
  request: PermissionRequest;
}

type StripItem =
  | ({ kind: 'permission'; key: string } & WorkerPermission)
  | { kind: 'waiting'; key: string; item: ProjectWaiting };

/* Everything the Project waits on the user for, most blocking first: a
   worker's approval, then failures, then the lead's questions, then the lead's
   wake cap. The first is open; the rest fold under it. */
export function WaitingStrip({
  project,
  onOpenWorker,
}: {
  project: ProjectView;
  onOpenWorker: (workerId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const permissions = useStoreSelector((state) => workerPermissions(state, project), shallowEqual);
  const gated = gatedRequests(project);
  const held = new Map<string, WorkerPermission>();
  const items: StripItem[] = [];
  for (const [workerId, request] of Object.entries(permissions)) {
    const taskId = project.tasks.find((task) => task.workers.some(({ id }) => id === workerId))?.id;
    const permission = { taskId, workerId, request };
    if (gated.has(request.requestId)) held.set(request.requestId, permission);
    else items.push({ kind: 'permission', key: request.requestId, ...permission });
  }
  items.push(
    ...[...project.waiting]
      .sort((a, b) => rank(a) - rank(b))
      .map((item) => ({ kind: 'waiting' as const, key: item.id, item })),
  );
  if (items.length === 0) return null;
  const shown = expanded ? items : items.slice(0, 1);
  const more = items.length - 1;

  return (
    <section
      aria-label="Waiting on you"
      data-testid="project-waiting"
      className="mb-2.5 overflow-hidden rounded-xl bg-raised shadow-lg"
    >
      <header className="flex items-center gap-2 px-4 pt-3">
        <h2 className="text-label text-secondary">Waiting on you</h2>
        <CountBadge size="sm">{items.length}</CountBadge>
        <span className="flex-1" />
        {more > 0 && (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            className="-my-1 -mr-2"
            labelClassName="flex items-center gap-1"
            onClick={() => {
              setExpanded((open) => !open);
            }}
          >
            {expanded ? 'Show less' : `${String(more)} more`}
            <RowCaret open={expanded} />
          </Button>
        )}
      </header>
      <ul className={expanded ? 'max-h-80 overflow-y-auto' : undefined}>
        {shown.map((entry) => (
          <li key={entry.key}>
            {entry.kind === 'permission' ? (
              <PermissionEntry
                taskId={entry.taskId}
                workerId={entry.workerId}
                request={entry.request}
                onReview={() => {
                  onOpenWorker(entry.workerId);
                }}
              />
            ) : (
              <WaitingEntry
                projectId={project.id}
                item={entry.item}
                permission={entry.item.requestId ? held.get(entry.item.requestId) : undefined}
                onOpenWorker={onOpenWorker}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function PermissionEntry({
  taskId,
  workerId,
  request,
  onReview,
}: {
  taskId: string | undefined;
  workerId: string;
  request: PermissionRequest;
  onReview: () => void;
}) {
  const dispatch = useStoreDispatch();
  const detail = request.detail.trim();
  const respond = (outcome: PermissionOutcome) => {
    respondPermission(request.appSessionId, request.requestId, outcome);
    dispatch({
      type: 'CLEAR_PERMISSION',
      appSessionId: request.appSessionId,
      requestId: request.requestId,
    });
  };
  return (
    <Entry
      icon={ShieldCheck}
      iconClassName="text-warning"
      kind="Approval"
      taskId={taskId}
      workerId={workerId}
      text={detail.split('\n')[0] || request.title || 'This request has no details.'}
    >
      <Button variant="ghost" size="sm" onClick={onReview}>
        Review
      </Button>
      {readsInFull(request) && (
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              respond('refuse');
            }}
          >
            Deny
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              respond('proceed_once');
            }}
          >
            Allow once
          </Button>
        </>
      )}
    </Entry>
  );
}

function WaitingEntry({
  projectId,
  item,
  permission,
  onOpenWorker,
}: {
  projectId: string;
  item: ProjectWaiting;
  /** The worker's own request this gate holds, while the worker still waits on it. */
  permission: WorkerPermission | undefined;
  onOpenWorker: (workerId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replying, setReplying] = useState(item.options.length === 0);
  const [reply, setReply] = useState('');
  const pair = PAIRS[item.kind];
  // A failure's options are what DROIDEX can do about it; there is nothing to tell the lead.
  const oneTap = item.kind === 'failure' && item.options.length > 0;

  const answer = async (text: string) => {
    if (busy || !text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await answerProject(projectId, item.id, text.trim());
      setReply('');
    } catch (answerError) {
      setError(answerError instanceof Error ? answerError.message : String(answerError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Entry
      {...LOOKS[item.kind]}
      taskId={item.taskId}
      workerId={item.workerId}
      text={item.text}
      error={error}
    >
      {pair ? (
        <>
          {permission && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onOpenWorker(permission.workerId);
              }}
            >
              Review
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void answer(pair[0])}>
            {pair[0]}
          </Button>
          {/* A request that doesn't read in full here is approved after a look in the worker's chat. */}
          {(!permission || readsInFull(permission.request)) && (
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() => void answer(pair[1])}
            >
              {pair[1]}
            </Button>
          )}
        </>
      ) : (
        <>
          {item.options.map((option) => (
            <Button
              key={option}
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void answer(option)}
            >
              {option}
            </Button>
          ))}
          {!oneTap &&
            (replying ? (
              <form
                className="min-w-48 flex-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  void answer(reply);
                }}
              >
                <Input
                  value={reply}
                  disabled={busy}
                  aria-label="Your answer"
                  placeholder={
                    item.kind === 'failure'
                      ? 'Tell the lead what to do'
                      : 'Answer in your own words'
                  }
                  onChange={(event) => {
                    setReply(event.target.value);
                  }}
                  actions={
                    <Button
                      type="submit"
                      variant="ghost"
                      size="sm"
                      disabled={busy || !reply.trim()}
                    >
                      Send
                    </Button>
                  }
                />
              </form>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setReplying(true);
                }}
              >
                Reply…
              </Button>
            ))}
        </>
      )}
    </Entry>
  );
}

function Entry({
  icon: Icon,
  iconClassName,
  kind,
  taskId,
  workerId,
  text,
  error,
  children,
}: {
  icon: IconComponent;
  iconClassName: string;
  kind: string;
  taskId: string | undefined;
  workerId: string | undefined;
  text: string;
  error?: string | null;
  children: ReactNode;
}) {
  const titles = useContext(ProjectTaskTitles);
  const title = taskId ? titles.get(taskId) : undefined;
  return (
    <div className="flex flex-col gap-2 px-4 pb-3.5 pt-2">
      <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted">
        <Icon aria-hidden="true" className={`size-icon-sm shrink-0 ${iconClassName}`} />
        <span className="truncate">
          {kind}
          {taskId && ` · ${taskId}`}
          {workerId && ` · ${workerId}`}
          {title && ` · ${title}`}
        </span>
      </span>
      <p className="whitespace-pre-wrap break-words text-body text-primary">{text}</p>
      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function rank(item: ProjectWaiting): number {
  if (item.kind === 'gate') return 0;
  if (item.kind === 'failure') return 1;
  if (item.kind === 'question') return 2;
  return 3;
}

// Only what reads in full on one line can be allowed from the strip; a request
// with no details is reviewed in the worker's chat.
function readsInFull(request: PermissionRequest): boolean {
  const detail = request.detail.trim();
  return (
    detail !== '' &&
    !detail.includes('\n') &&
    !request.diff &&
    request.kind !== 'spec' &&
    request.kind !== 'mission_plan'
  );
}
