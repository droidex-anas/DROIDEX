import type { z } from 'zod/v3';
import type {
  projectWorkerViewSchema,
  projectTaskViewSchema,
  projectWaitingSchema,
  projectPlanTaskSchema,
  projectPlanSchema,
  projectLeadSchema,
  startedLeadSchema,
  projectViewSchema,
  projectFileEntrySchema,
  projectEventSchema,
} from './wire/projects.js';
import type { ProviderKind } from './harnesses.js';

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

/** The effects only the user may allow, for Project workers and Bot alike. */
export const GATE_KINDS = [
  'merge-to-main',
  'deploy',
  'delete',
  'spend',
  'send-outside',
  'change-goal',
] as const;

export type GateKind = (typeof GATE_KINDS)[number];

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
  'lead-6',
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

export type ProjectWorkerView = z.infer<typeof projectWorkerViewSchema>;

export type ProjectTaskView = z.infer<typeof projectTaskViewSchema>;

export const PROJECT_WAITING_KINDS = ['question', 'gate', 'failure'] as const;

/** Something the Project cannot move past without the user. */
export type ProjectWaiting = z.infer<typeof projectWaitingSchema>;

/** One PLAN.md task. The Project record owns its state. */
export type ProjectPlanTask = z.infer<typeof projectPlanTaskSchema>;

export type ProjectPlan = z.infer<typeof projectPlanSchema>;

export type ProjectLead = z.infer<typeof projectLeadSchema>;

/** A lead whose session started, so its chat is part of the Project's conversation. */
export type StartedLead = z.infer<typeof startedLeadSchema>;

export type ProjectView = z.infer<typeof projectViewSchema>;

export type ProjectFileEntry = z.infer<typeof projectFileEntrySchema>;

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
  /** Another model carries on in the lead's chat; another harness leads from a new chat on its next wake. */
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

export type ProjectEvent = z.infer<typeof projectEventSchema>;
