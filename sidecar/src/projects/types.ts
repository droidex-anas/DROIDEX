import type { ProjectLead, ProjectTaskState } from '@droidex/protocol';

/** A PLAN.md task's runtime state. PLAN.md owns its title, harness and order. */
interface ProjectTask {
  id: string;
  workerAppSessionId?: string;
  state: ProjectTaskState;
}

/** A wake the lead set for itself. */
export type ProjectWake =
  | { id: string; kind: 'time'; at: number; note: string }
  | { id: string; kind: 'pull-request'; url: string; note: string };

/** Something the Project cannot move past without the user. */
interface ProjectWaiting {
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
  wakes: ProjectWake[];
  waiting: ProjectWaiting[];
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}
