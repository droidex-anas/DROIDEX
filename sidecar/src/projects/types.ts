import type {
  DroidProfile,
  ProjectLead,
  ProjectTaskState,
  ProjectWorkerView,
  ProviderKind,
} from '@droidex/protocol';
import type { GateKind } from './gateNet.js';

/** Launch settings kept while a worker is waiting for admission. */
export interface QueuedWorkerLaunch {
  harness: ProviderKind;
  model: string;
  profile?: DroidProfile;
  effort?: 'low' | 'medium' | 'high';
  restart: boolean;
}

export interface ProjectCommandGrant {
  command: string;
  worktree: string;
  assignmentId: string;
  expiresAt: number;
}

export interface ProjectTask {
  id: string;
  state: ProjectTaskState;
  workers: ProjectWorker[];
  /** The workers whose BRIEF.md and HANDOFF.md the task folder's copies mirror. */
  briefFrom?: string;
  handoffFrom?: string;
  resolvedSummary?: string;
  resolvedAt?: number;
  pendingQuestion?: string;
}

export interface ProjectWorker extends ProjectWorkerView {
  /** At least one launch of this worker took its first turn. */
  started?: true;
  worktree?: string;
  branch?: string;
  queuedAt?: number;
  /** A restart may reuse the same session. */
  assignmentId?: string;
  commandGrants?: ProjectCommandGrant[];
  ports?: string;
  queuedLaunch?: QueuedWorkerLaunch;
  pendingStart?: {
    previous?: Pick<
      ProjectWorker,
      'assignmentId' | 'appSessionId' | 'modelId' | 'queuedAt' | 'ports' | 'queuedLaunch'
    > & {
      state: 'paused' | 'queued';
    };
    previousBrief?: string;
    previousCanonical?: string;
    previousBriefFrom?: string;
    briefVersion: string;
  };
  handoffUpdatedAt?: number;
  lastReport?: string;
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
  | { kind: 'time'; at: number; note: string }
  | { kind: 'pull-request'; url: string; note: string; seen?: PullRequestSeen };

export type ProjectWake = WakeRequest & { id: string };

/** A wake waiting for a lead turn. Only a `message` is the user's own words. */
export interface LeadWake {
  id: string;
  kind: 'message' | 'report' | 'time' | 'pull-request';
  text: string;
  at: number;
  nativeRequest?: { appSessionId: string; requestId: string };
}

/** Something the Project cannot move past without the user. */
export type ProjectWaiting = {
  id: string;
  text: string;
  createdAt: number;
} & (
  | {
      kind: 'question' | 'failure' | 'wake-cap';
      taskId?: string;
      workerId?: string;
      options: string[];
    }
  | {
      kind: 'gate';
      workerId: string;
      taskId: string;
      options: ['Approve', 'Deny'];
      appSessionId: string;
      assignmentId: string;
      step: { requestId: string } | { kind: GateKind; what: string; command?: string; why: string };
    }
);

export interface ProjectRecord {
  /** A UUID, which also names the Project folder. */
  id: string;
  name: string;
  /** The user's words, verbatim. A new goal resets `goalWakes`. */
  goal: string;
  cwd: string;
  lead: ProjectLead;
  tasks: ProjectTask[];
  /** Lead wakes spent on the current goal. */
  goalWakes: number;
  /** Wakes the lead set, which fire into `inbox`. */
  wakes: ProjectWake[];
  /** Wakes waiting for a lead turn, oldest first. */
  inbox: LeadWake[];
  waiting: ProjectWaiting[];
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}
