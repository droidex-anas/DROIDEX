import type {
  DroidProfile,
  PermissionRequest,
  ProjectLead,
  StartedLead,
  ProjectTaskState,
  ProjectWorkerView,
  ProviderKind,
  ReasoningEffort,
} from '@droidex/protocol';
import type { GateKind } from './gateNet.js';

/** Launch settings kept while a worker is waiting for admission. */
export interface QueuedWorkerLaunch {
  harness: ProviderKind;
  model: string;
  profile?: DroidProfile;
  effort?: ReasoningEffort;
  ultracode?: boolean;
  restart: boolean;
  /** A restart on another harness, after the user's move tap. */
  moved?: true;
}

export interface ProjectCommandGrant {
  command: string;
  worktree: string;
  assignmentId: string;
  expiresAt: number;
}

export interface ProjectTask {
  id: string;
  title?: string;
  state: ProjectTaskState;
  workers: ProjectWorker[];
  /** The workers whose BRIEF.md and HANDOFF.md the task folder's copies mirror. */
  briefFrom?: string;
  handoffFrom?: string;
  resolvedSummary?: string;
  resolvedAt?: number;
  pendingQuestion?: string;
  rescue?: ProjectRescue;
}

/** A read-only agent rewriting one stopped worker's HANDOFF.md from its transcript. */
export interface ProjectRescue {
  appSessionId: string;
  workerId: string;
  /** The stopped run it rescues; a later run of the same worker is not its to read. */
  workerAppSessionId: string;
  /** The failure DROIDEX started it for; its report then offers the user a move. */
  failure?: WorkerFailure;
}

export interface WorkerFailure {
  harness: ProviderKind;
  summary: string;
  resetsAt?: number;
}

/** What tapping one option of a failure item does. */
export type FailureChoice =
  | { kind: 'move'; harness: ProviderKind; model: string; profile?: DroidProfile }
  | { kind: 'restart-lead'; harness: ProviderKind; model: string }
  | { kind: 'wait'; at: number }
  | { kind: 'keep-paused' };

export interface ProjectWorker extends Omit<ProjectWorkerView, 'title'> {
  title?: string;
  /** At least one launch of this worker took its first turn. */
  started?: true;
  worktree?: string;
  branch?: string;
  baseCommit?: string;
  queuedAt?: number;
  /** A restart may reuse the same session. */
  assignmentId?: string;
  commandGrants?: ProjectCommandGrant[];
  ports?: string;
  queuedLaunch?: QueuedWorkerLaunch;
  pendingStart?: {
    previous?: Pick<
      ProjectWorker,
      | 'assignmentId'
      | 'appSessionId'
      | 'harness'
      | 'modelId'
      | 'queuedAt'
      | 'ports'
      | 'queuedLaunch'
      | 'title'
    > & {
      state: 'paused' | 'queued' | 'done';
    };
    previousBrief?: string;
    previousCanonical?: string;
    previousBriefFrom?: string;
    briefVersion: string;
  };
  handoffUpdatedAt?: number;
  pendingQuestion?: {
    requestId: string;
    summary: string;
    options: string[];
    createdAt: number;
  };
  resumeState?: 'queued' | 'working' | 'paused';
}

/** What a polled pull request showed last, so a change while the app was closed still wakes the lead. */
export interface PullRequestSeen {
  checks: 'pending' | 'passed' | 'failed';
  review: string;
}

export type WakeRequest =
  | {
      kind: 'time';
      at: number;
      note: string;
      /** A failure's reset wake continues this chat; the lead did not set it. */
      resumes?: string;
    }
  | { kind: 'pull-request'; url: string; note: string; seen?: PullRequestSeen };

export type ProjectWake = WakeRequest & { id: string };

/** A wake waiting for a lead turn. Only a `message` is the user's own words; `bot` is DROIDEX Bot's. */
export interface LeadWake {
  id: string;
  kind: 'message' | 'bot' | 'report' | 'time' | 'pull-request';
  text: string;
  at: number;
  nativeRequest?: { appSessionId: string; requestId: string };
}

/** What a worker's harness asked to do, as the gate that holds it shows it. */
export type WorkerRequest = Pick<PermissionRequest, 'requestId' | 'detail' | 'diff' | 'access'>;

/** Something the Project cannot move past without the user. */
export type ProjectWaiting = {
  id: string;
  text: string;
  createdAt: number;
} & (
  | {
      kind: 'question';
      taskId?: string;
      workerId?: string;
      options: string[];
    }
  | {
      kind: 'failure';
      taskId?: string;
      workerId?: string;
      /** The stopped run a worker's item acts on; a tap does nothing once the worker ran again. */
      workerAppSessionId?: string;
      options: string[];
      /** What each option does, by index; an item without them takes a reply in the user's words. */
      choices?: FailureChoice[];
    }
  | {
      kind: 'gate';
      workerId: string;
      taskId: string;
      options: ['Approve', 'Deny'];
      appSessionId: string;
      assignmentId: string;
      step: WorkerRequest | { kind: GateKind; what: string; command?: string; why: string };
    }
);

export interface ProjectRecord {
  /** A UUID, which also names the Project folder. */
  id: string;
  name: string;
  /** The user's words, verbatim. */
  goal: string;
  cwd: string;
  /** The branch `cwd` has checked out, which the Project's pull requests merge into. */
  integrationBranch?: string;
  lead: ProjectLead;
  /** Replaced leads that had a chat, oldest first. */
  earlierLeads?: StartedLead[];
  tasks: ProjectTask[];
  /** Wakes the lead set, which fire into `inbox`. */
  wakes: ProjectWake[];
  /** Wakes waiting for a lead turn, oldest first. */
  inbox: LeadWake[];
  /** The failed lead chat, which takes no wake until it is restarted, answers a turn, or its reset wake fires. */
  heldLead?: string;
  waiting: ProjectWaiting[];
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}
