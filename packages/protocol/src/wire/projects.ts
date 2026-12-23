import { z } from 'zod/v3';
import { PROJECT_TASK_STATES, PROJECT_WAITING_KINDS, PROJECT_WORKER_STATES } from '../projects.js';
import { computerAccessSchema, finiteNum, nonEmptyStr, nonNegInt } from './primitives.js';
import { providerKindSchema } from './providers.js';

const workerId = z.string().regex(/^W[1-9]\d*$/);

export const projectWorkerViewSchema = z.object({
  id: workerId,
  title: nonEmptyStr,
  label: nonEmptyStr,
  harness: providerKindSchema,
  modelId: nonEmptyStr.optional(),
  appSessionId: nonEmptyStr.optional(),
  state: z.enum(PROJECT_WORKER_STATES),
  pullRequestUrl: nonEmptyStr.optional(),
  lastReport: z.string().optional(),
  reportedAt: finiteNum.optional(),
  changedFiles: nonNegInt.optional(),
  baseCommit: nonEmptyStr.optional(),
});

export const projectTaskViewSchema = z.object({
  id: nonEmptyStr,
  title: nonEmptyStr,
  workers: z.array(projectWorkerViewSchema),
  resolvedSummary: nonEmptyStr.optional(),
  resolvedAt: finiteNum.optional(),
  state: z.enum(PROJECT_TASK_STATES),
});

export const projectWaitingSchema = z
  .object({
    id: nonEmptyStr,
    kind: z.enum(PROJECT_WAITING_KINDS),
    taskId: nonEmptyStr.optional(),
    workerId: workerId.optional(),
    text: z.string(),
    options: z.array(z.string()),
    /** The worker's own request a gate holds, so whoever sees the gate can read it. */
    request: z
      .object({
        requestId: nonEmptyStr,
        detail: z.string(),
        diff: z.string().optional(),
        access: computerAccessSchema.optional(),
      })
      .optional(),
    command: nonEmptyStr.optional(),
    createdAt: finiteNum,
  })
  .refine((item) => item.command === undefined || item.kind === 'gate');

export const projectPlanTaskSchema = z.object({
  id: nonEmptyStr,
  title: z.string(),
  owner: z.string(),
  harness: providerKindSchema,
  order: finiteNum,
  reviews: nonEmptyStr.optional(),
  doneWhen: z.string(),
  assumptions: z.array(z.string()),
});

export const projectPlanSchema = z.object({
  goal: z.string(),
  tasks: z.array(projectPlanTaskSchema),
});

export const projectLeadSchema = z.object({
  provider: providerKindSchema,
  modelId: nonEmptyStr.optional(),
  appSessionId: nonEmptyStr.optional(),
});

export const startedLeadSchema = projectLeadSchema.extend({ appSessionId: nonEmptyStr });

export const projectViewSchema = z
  .object({
    id: nonEmptyStr,
    name: nonEmptyStr,
    goal: z.string(),
    cwd: nonEmptyStr,
    folder: nonEmptyStr,
    integrationBranch: nonEmptyStr.optional(),
    lead: projectLeadSchema,
    earlierLeads: z.array(startedLeadSchema).optional(),
    tasks: z.array(projectTaskViewSchema),
    waiting: z.array(projectWaitingSchema),
    createdAt: finiteNum,
    updatedAt: finiteNum,
    archivedAt: finiteNum.optional(),
  })
  .refine((project) => {
    const leadIds = (project.earlierLeads ?? []).map((lead) => lead.appSessionId);
    if (project.lead.appSessionId !== undefined) leadIds.push(project.lead.appSessionId);
    const workerIds = project.tasks.flatMap((task) => task.workers.map((worker) => worker.id));
    return new Set(leadIds).size === leadIds.length && new Set(workerIds).size === workerIds.length;
  });

export const projectFileEntrySchema = z.object({
  path: nonEmptyStr,
  version: nonEmptyStr,
  updatedAt: finiteNum,
});

const result = z.object({ requestId: nonEmptyStr });
const success = result.extend({ ok: z.literal(true) });
const failure = result.extend({ ok: z.literal(false), error: nonEmptyStr });

export const projectsSnapshotSchema = z.object({
  type: z.literal('projects.snapshot'),
  projects: z.array(projectViewSchema),
});
export const projectResultSchema = z.discriminatedUnion('ok', [
  success.extend({ type: z.literal('project.result'), project: projectViewSchema.optional() }),
  failure.extend({ type: z.literal('project.result') }),
]);
export const projectFilesResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.files.result'),
    files: z.array(projectFileEntrySchema),
  }),
  failure.extend({ type: z.literal('project.files.result') }),
]);
export const projectPlanResultSchema = z.discriminatedUnion('ok', [
  success.extend({ type: z.literal('project.plan.result'), plan: projectPlanSchema.nullable() }),
  failure.extend({ type: z.literal('project.plan.result') }),
]);
export const projectFileResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.file.result'),
    path: nonEmptyStr,
    content: z.string(),
    version: nonEmptyStr,
  }),
  failure.extend({ type: z.literal('project.file.result') }),
]);

export const projectEventSchema = z.union([
  projectsSnapshotSchema,
  projectResultSchema,
  projectFilesResultSchema,
  projectPlanResultSchema,
  projectFileResultSchema,
]);
