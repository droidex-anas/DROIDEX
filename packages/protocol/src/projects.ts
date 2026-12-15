import type { ProviderKind } from './providers.js';

/** Where a task stands, as the Project's Plan shows it. */
export const PROJECT_TASK_STATES = [
  'planned',
  'queued',
  'working',
  'waiting on you',
  'paused',
  'done',
] as const;

export type ProjectTaskState = (typeof PROJECT_TASK_STATES)[number];

/**
 * A Project role's tool set and its version. The number goes up when a role's
 * tools or schemas change in a way a chat holding the older set would get
 * wrong; a new optional argument leaves it alone.
 */
export const PROJECT_TOOL_SETS = [
  'lead-1',
  'lead-2',
  'lead-3',
  'lead-4',
  'lead-5',
  'worker-1',
  'worker-2',
  'worker-3',
  'worker-4',
  'worker-5',
  'rescue-1',
] as const;

export type ProjectToolSet = (typeof PROJECT_TOOL_SETS)[number];

export function isProjectToolSet(value: unknown): value is ProjectToolSet {
  return PROJECT_TOOL_SETS.some((set) => set === value);
}

export const PROJECT_WORKER_STATES = [
  'queued',
  'working',
  'waiting on you',
  'paused',
  'done',
  'stopped',
] as const;
export type ProjectWorkerState = (typeof PROJECT_WORKER_STATES)[number];

export interface ProjectWorkerView {
  id: string;
  title: string;
  label: string;
  harness: ProviderKind;
  modelId?: string;
  appSessionId?: string;
  state: ProjectWorkerState;
  pullRequestUrl?: string;
  sharedWorktreeFrom?: string;
  /** The message of the worker's latest report, such as "T2 blocked: …". */
  lastReport?: string;
  /** When the worker last reported. */
  reportedAt?: number;
  /** Files changed in the worker's checkout when it last reported. */
  changedFiles?: number;
  /**
   * The commit the worker's own checkout started from, which `changedFiles` counts against.
   * Absent when the worker works in the Project's folder.
   */
  baseCommit?: string;
}

export interface ProjectTaskView {
  /** `T1`, `T2`, ... as PLAN.md names it. */
  id: string;
  title: string;
  /** Oldest first. */
  workers: ProjectWorkerView[];
  /** The lead's verification summary, set when it resolves the task. */
  resolvedSummary?: string;
  state: ProjectTaskState;
}

/** `wake-cap` is the one item the lead's wake cap raises; it takes Continue or Stop. */
export const PROJECT_WAITING_KINDS = ['question', 'gate', 'failure', 'wake-cap'] as const;

/** Something the Project cannot move past without the user. */
export interface ProjectWaiting {
  id: string;
  kind: (typeof PROJECT_WAITING_KINDS)[number];
  taskId?: string;
  /** The worker it concerns, when one does. */
  workerId?: string;
  text: string;
  /** The answers the user can pick; empty when only a reply in their own words fits. */
  options: string[];
  /** The worker's own permission request a gate holds, when it holds one. */
  requestId?: string;
  /** The command supplied with an explicit gate request. */
  command?: string;
  createdAt: number;
}

/** One PLAN.md task. The Project record owns its state. */
export interface ProjectPlanTask {
  id: string;
  title: string;
  owner: string;
  harness: ProviderKind;
  /** Tasks with the same order may run at once. */
  order: number;
  /** The task this one reviews, which must run on another harness. */
  reviews?: string;
  doneWhen: string;
  assumptions: string[];
}

export interface ProjectPlan {
  goal: string;
  tasks: ProjectPlanTask[];
}

export interface ProjectLead {
  provider: ProviderKind;
  modelId?: string;
  /** Set once the lead's session has started. */
  appSessionId?: string;
}

/** A lead whose session started, so its chat is part of the Project's conversation. */
export interface StartedLead extends ProjectLead {
  appSessionId: string;
}

export interface ProjectView {
  id: string;
  name: string;
  /** The user's words, verbatim. */
  goal: string;
  /** The repository the Project's workers branch from. */
  cwd: string;
  /** The Project folder on disk, which holds the team's files. */
  folder: string;
  lead: ProjectLead;
  /** The leads before this one that had a chat, oldest first; their chats open the Project's conversation. */
  earlierLeads?: StartedLead[];
  tasks: ProjectTaskView[];
  /** Oldest first. */
  waiting: ProjectWaiting[];
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}

export interface ProjectFileEntry {
  /** Relative to the Project folder, for example `tasks/T1/HANDOFF.md`. */
  path: string;
  version: string;
  updatedAt: number;
}

export type ProjectCommand =
  | { type: 'projects.list' }
  | {
      type: 'project.create';
      requestId: string;
      name: string;
      goal: string;
      cwd: string;
      lead: { provider: ProviderKind; modelId?: string };
    }
  | { type: 'project.read'; requestId: string; projectId: string }
  | { type: 'project.rename'; requestId: string; projectId: string; name: string }
  /** A different harness or model leads from a new chat on the lead's next wake. */
  | {
      type: 'project.lead.set';
      requestId: string;
      projectId: string;
      lead: { provider: ProviderKind; modelId?: string };
    }
  | { type: 'project.archive'; requestId: string; projectId: string; archived: boolean }
  | { type: 'project.delete'; requestId: string; projectId: string }
  | { type: 'project.files.list'; requestId: string; projectId: string }
  /** The user's message to the lead, delivered on its next wake. */
  | { type: 'project.message'; requestId: string; projectId: string; text: string }
  /** Answers a "Waiting on you" item with one of its options, or the user's own words. */
  | {
      type: 'project.answer';
      requestId: string;
      projectId: string;
      waitingId: string;
      answer: string;
    }
  | { type: 'project.plan.read'; requestId: string; projectId: string }
  | { type: 'project.file.read'; requestId: string; projectId: string; path: string }
  | {
      type: 'project.file.write';
      requestId: string;
      projectId: string;
      path: string;
      content: string;
      /** The version the edit started from; a newer file refuses the write. */
      baseVersion?: string;
    };

interface ProjectFailure<Type extends string> {
  type: Type;
  requestId: string;
  ok: false;
  error: string;
}

export type ProjectEvent =
  | { type: 'projects.snapshot'; projects: ProjectView[] }
  | { type: 'project.result'; requestId: string; ok: true; project?: ProjectView }
  | ProjectFailure<'project.result'>
  | { type: 'project.files.result'; requestId: string; ok: true; files: ProjectFileEntry[] }
  | ProjectFailure<'project.files.result'>
  /** `plan` is null until the lead first writes PLAN.md. */
  | { type: 'project.plan.result'; requestId: string; ok: true; plan: ProjectPlan | null }
  | ProjectFailure<'project.plan.result'>
  | {
      type: 'project.file.result';
      requestId: string;
      ok: true;
      path: string;
      content: string;
      version: string;
    }
  | ProjectFailure<'project.file.result'>;
