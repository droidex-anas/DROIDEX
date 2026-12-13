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

/** A Project role's tool set and its version; the number goes up when a role's tools or schemas change. */
export const PROJECT_TOOL_SETS = ['lead-1', 'worker-1', 'worker-2', 'rescue-1'] as const;

export type ProjectToolSet = (typeof PROJECT_TOOL_SETS)[number];

export function isProjectToolSet(value: unknown): value is ProjectToolSet {
  return PROJECT_TOOL_SETS.some((set) => set === value);
}

export interface ProjectTaskView {
  /** `T1`, `T2`, ... as PLAN.md names it. */
  id: string;
  workerAppSessionId?: string;
  state: ProjectTaskState;
}

export interface ProjectLead {
  provider: ProviderKind;
  modelId?: string;
  /** Set once the lead's session has started. */
  appSessionId?: string;
}

export interface ProjectView {
  id: string;
  name: string;
  /** The user's words, verbatim. */
  goal: string;
  /** The repository the Project's workers branch from. */
  cwd: string;
  lead: ProjectLead;
  tasks: ProjectTaskView[];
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
  | { type: 'project.archive'; requestId: string; projectId: string; archived: boolean }
  | { type: 'project.delete'; requestId: string; projectId: string }
  | { type: 'project.files.list'; requestId: string; projectId: string }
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
  | {
      type: 'project.file.result';
      requestId: string;
      ok: true;
      path: string;
      content: string;
      version: string;
    }
  | ProjectFailure<'project.file.result'>;
