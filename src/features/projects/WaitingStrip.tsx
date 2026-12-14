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

/** The longest text a row shows unclipped. */
export const SHORT_TEXT = 140;

// A gate or the wake cap takes one of two answers and never the user's own words.
const PAIRS: Partial<Record<ProjectWaiting['kind'], readonly [string, string]>> = {
  gate: ['Deny', 'Approve'],
  'wake-cap': ['Stop', 'Continue'],
};

export interface WorkerPermission {
  taskId: string | undefined;
  workerId: string;
  request: PermissionRequest;
}

/** One thing the Project waits on the user for. */
export type WaitingEntry =
  | ({ kind: 'permission'; key: string } & WorkerPermission)
  | {
      kind: 'waiting';
      key: string;
      item: ProjectWaiting;
      /** The worker's own request a gate holds, while the worker still waits on it. */
      permission: WorkerPermission | undefined;
    };

/* Everything the Project waits on the user for, most blocking first: a
   worker's approval, then failures, then the lead's questions, then the lead's
   wake cap. */
export function useWaitingEntries(project: ProjectView): WaitingEntry[] {
  const permissions = useStoreSelector((state) => workerPermissions(state, project), shallowEqual);
  const gated = gatedRequests(project);
  const held = new Map<string, WorkerPermission>();
  const entries: WaitingEntry[] = [];
  for (const [workerId, request] of Object.entries(permissions)) {
    const taskId = project.tasks.find((task) => task.workers.some(({ id }) => id === workerId))?.id;
    const permission = { taskId, workerId, request };
    if (gated.has(request.requestId)) held.set(request.requestId, permission);
    else entries.push({ kind: 'permission', key: request.requestId, ...permission });
  }
  entries.push(
    ...[...project.waiting]
      .sort((a, b) => rank(a) - rank(b))
      .map((item) => ({
        kind: 'waiting' as const,
        key: item.id,
        item,
        permission: item.requestId ? held.get(item.requestId) : undefined,
      })),
  );
  return entries;
}

/* What waits on the user, above the composer while the Tasks panel is closed.
   The first is open; the rest fold under it. */
export function WaitingStrip({
  project,
  onOpenWorker,
}: {
  project: ProjectView;
  onOpenWorker: (workerId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const entries = useWaitingEntries(project);
  if (entries.length === 0) return null;
  const shown = expanded ? entries : entries.slice(0, 1);
  const more = entries.length - 1;

  return (
    <section
      aria-label="Waiting on you"
      data-testid="project-waiting"
      className="mb-2.5 overflow-hidden rounded-xl bg-raised shadow-lg"
    >
      <header className="flex items-center gap-2 px-4 pt-3">
        <h2 className="text-label text-secondary">Waiting on you</h2>
        <CountBadge size="sm">{entries.length}</CountBadge>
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
      {/* Capped even for one entry: with Tasks hidden, a long approval must not push the composer away. */}
      <ul className="overflow-y-auto" style={{ maxHeight: 'min(20rem, 40vh)' }}>
        {shown.map((entry) => (
          <li key={entry.key}>
            <StripEntry
              projectId={project.id}
              archived={project.archivedAt !== undefined}
              entry={entry}
              onOpenWorker={onOpenWorker}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function StripEntry({
  projectId,
  archived,
  entry,
  onOpenWorker,
}: {
  projectId: string;
  archived: boolean;
  entry: WaitingEntry;
  onOpenWorker: (workerId: string) => void;
}) {
  const titles = useContext(ProjectTaskTitles);
  const answer = useAnswer(projectId, entry.key);
  const look = entry.kind === 'permission' ? LOOKS.gate : LOOKS[entry.item.kind];
  const taskId = entry.kind === 'permission' ? entry.taskId : entry.item.taskId;
  const workerId = entry.kind === 'permission' ? entry.workerId : entry.item.workerId;
  const title = taskId ? titles.get(taskId) : undefined;
  const Icon = look.icon;
  return (
    <div className="flex flex-col gap-2 px-4 pb-3.5 pt-2">
      <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted">
        <Icon aria-hidden="true" className={`size-icon-sm shrink-0 ${look.iconClassName}`} />
        <span className="truncate">
          {look.kind}
          {taskId && ` · ${taskId}`}
          {workerId && ` · ${workerId}`}
          {title && ` · ${title}`}
        </span>
      </span>
      <p className="whitespace-pre-wrap break-words text-body text-primary">{waitingText(entry)}</p>
      <AnswerError error={answer.error} />
      <div className="flex flex-wrap items-center gap-2">
        {archived ? (
          <ArchivedNote />
        ) : takesReply(entry) ? (
          <ReplyChoices
            item={entry.item}
            answer={answer}
            replyOpen={entry.item.options.length === 0}
          />
        ) : (
          <WaitingButtons entry={entry} answer={answer} onOpenWorker={onOpenWorker} />
        )}
      </div>
    </div>
  );
}

/** What an entry asks, in one block of text. */
export function waitingText(entry: WaitingEntry): string {
  if (entry.kind === 'waiting') return entry.item.text;
  const detail = entry.request.detail.trim();
  return detail.split('\n')[0] || entry.request.title || 'This request has no details.';
}

/** The word that names what the user is asked for, such as "Approve" or "Question". */
export function waitingKind(entry: WaitingEntry): { label: string; className: string } {
  if (entry.kind === 'permission') return { label: 'Approve', className: 'text-warning' };
  if (entry.item.kind === 'failure') return { label: 'Failed', className: 'text-danger' };
  if (entry.item.kind === 'gate') return { label: 'Approve', className: 'text-warning' };
  if (entry.item.kind === 'wake-cap') return { label: 'Lead paused', className: 'text-warning' };
  return { label: 'Asks', className: 'text-warning' };
}

/** Whether the entry is answered in the user's own words or by picking an option. */
export function takesReply(
  entry: WaitingEntry,
): entry is Extract<WaitingEntry, { kind: 'waiting' }> {
  if (entry.kind !== 'waiting' || PAIRS[entry.item.kind]) return false;
  // A failure's options are what DROIDEX can do about it; there is nothing to tell the lead.
  return !(entry.item.kind === 'failure' && entry.item.options.length > 0);
}

export interface Answer {
  busy: boolean;
  error: string | null;
  /** Resolves whether the lead took the answer. */
  send: (text: string) => Promise<boolean>;
}

export function useAnswer(projectId: string, waitingId: string): Answer {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (text: string) => {
    if (busy || !text.trim()) return false;
    setBusy(true);
    setError(null);
    try {
      await answerProject(projectId, waitingId, text.trim());
      return true;
    } catch (answerError) {
      setError(answerError instanceof Error ? answerError.message : String(answerError));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, send };
}

/** An archived Project takes no answers. */
export function ArchivedNote() {
  return <span className="text-caption text-muted">Unarchive the project to answer.</span>;
}

export function AnswerError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-caption text-danger">
      {error}
    </p>
  );
}

/**
 * The one-tap answers: a worker's permission, a gate or the wake cap's pair,
 * or a failure's options. Entries that take the user's words use ReplyChoices.
 */
export function WaitingButtons({
  entry,
  answer,
  onOpenWorker,
  textClipped = false,
}: {
  entry: WaitingEntry;
  answer: Answer;
  onOpenWorker: (workerId: string) => void;
  /** Part of what is asked is hidden, so nothing may be approved from here. */
  textClipped?: boolean;
}) {
  const dispatch = useStoreDispatch();
  if (entry.kind === 'permission') {
    const { request } = entry;
    const respond = (outcome: PermissionOutcome) => {
      respondPermission(request.appSessionId, request.requestId, outcome);
      dispatch({
        type: 'CLEAR_PERMISSION',
        appSessionId: request.appSessionId,
        requestId: request.requestId,
      });
    };
    return (
      <>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onOpenWorker(entry.workerId);
          }}
        >
          Review
        </Button>
        {readsInFull(request) && !textClipped && (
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
      </>
    );
  }
  const { item, permission } = entry;
  const pair = PAIRS[item.kind];
  if (!pair)
    return item.options.map((option) => (
      <Button
        key={option}
        variant="secondary"
        size="sm"
        disabled={answer.busy}
        onClick={() => void answer.send(option)}
      >
        {option}
      </Button>
    ));
  return (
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
      <Button
        variant="ghost"
        size="sm"
        disabled={answer.busy}
        onClick={() => void answer.send(pair[0])}
      >
        {pair[0]}
      </Button>
      {/* A request that doesn't read in full here is approved after a look in the worker's chat. */}
      {!textClipped && (!permission || readsInFull(permission.request)) && (
        <Button
          variant="primary"
          size="sm"
          disabled={answer.busy}
          onClick={() => void answer.send(pair[1])}
        >
          {pair[1]}
        </Button>
      )}
    </>
  );
}

/** A question's options and a field for the user's own words. */
export function ReplyChoices({
  item,
  answer,
  replyOpen,
  focusField = false,
}: {
  item: ProjectWaiting;
  answer: Answer;
  /** Shows the field at once rather than behind "Reply…". */
  replyOpen: boolean;
  /** Takes focus into the field as it appears, for a reply the user just asked to write. */
  focusField?: boolean;
}) {
  const [replying, setReplying] = useState(replyOpen);
  const [reply, setReply] = useState('');
  let field: ReactNode;
  if (replying)
    field = (
      <form
        className="min-w-48 flex-1"
        onSubmit={(event) => {
          event.preventDefault();
          void answer.send(reply).then((sent) => {
            if (sent) setReply('');
          });
        }}
      >
        <Input
          value={reply}
          disabled={answer.busy}
          autoFocus={focusField || !replyOpen}
          aria-label="Your answer"
          placeholder={
            item.kind === 'failure' ? 'Tell the lead what to do' : 'Answer in your own words'
          }
          onChange={(event) => {
            setReply(event.target.value);
          }}
          actions={
            <Button type="submit" variant="ghost" size="sm" disabled={answer.busy || !reply.trim()}>
              Send
            </Button>
          }
        />
      </form>
    );
  else
    field = (
      <Button
        variant="ghost"
        size="sm"
        disabled={answer.busy}
        onClick={() => {
          setReplying(true);
        }}
      >
        Reply…
      </Button>
    );
  return (
    <>
      {item.options.map((option) => (
        <Button
          key={option}
          variant="secondary"
          size="sm"
          disabled={answer.busy}
          onClick={() => void answer.send(option)}
        >
          {option}
        </Button>
      ))}
      {field}
    </>
  );
}

function rank(item: ProjectWaiting): number {
  if (item.kind === 'gate') return 0;
  if (item.kind === 'failure') return 1;
  if (item.kind === 'question') return 2;
  return 3;
}

// Only a short one-line request can be allowed from a row, so the user always
// sees all of what they allow; anything else is reviewed in the worker's chat.
function readsInFull(request: PermissionRequest): boolean {
  const detail = request.detail.trim();
  return (
    detail !== '' &&
    detail.length <= SHORT_TEXT &&
    !detail.includes('\n') &&
    !request.diff &&
    request.kind !== 'spec' &&
    request.kind !== 'mission_plan'
  );
}
