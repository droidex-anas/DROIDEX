import type { DroidProfile, ProjectLead, ProjectTaskState, ProviderKind } from '@droidex/protocol';

/** Launch settings kept while a worker is waiting for admission. */
export interface QueuedWorkerLaunch {
  harness: ProviderKind;
  model: string;
  profile?: DroidProfile;
  effort?: 'low' | 'medium' | 'high';
  restart: boolean;
}

/** A PLAN.md task's runtime state. PLAN.md owns its title, harness and order. */
export interface ProjectTask {
  id: string;
  workerAppSessionId?: string;
  /** When the task began waiting for one of the three worker slots; set while its state is `queued`. */
  queuedAt?: number;
  /** A restart may reuse the same session. */
  assignmentId?: string;
  ports?: string;
  queuedLaunch?: QueuedWorkerLaunch;
  pendingStart?: {
    previous: Pick<
      ProjectTask,
      'assignmentId' | 'workerAppSessionId' | 'queuedAt' | 'ports' | 'queuedLaunch'
    > & {
      state: 'planned' | 'paused' | 'queued';
    };
    previousBrief?: string;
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
  pullRequestUrl?: string;
  state: ProjectTaskState;
  resumeState?: Exclude<ProjectTaskState, 'waiting on you'>;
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
export interface ProjectWaiting {
  id: string;
  kind: 'question' | 'gate' | 'failure';
  taskId?: string;
  text: string;
  options: string[];
  createdAt: number;
}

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
