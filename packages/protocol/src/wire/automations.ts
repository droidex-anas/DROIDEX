import { z } from 'zod/v3';
import { parseCronExpression } from '../cron.js';
import {
  autonomySchema,
  boundedInt,
  finiteNum,
  nonEmptyStr,
  nonNegInt,
  reasoningEffortSchema,
} from './primitives.js';

function isValidTime(value: string): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  return match !== null && Number(match[1]) <= 23 && Number(match[2]) <= 59;
}

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}

export const automationExecutionModeSchema = z.enum(['local', 'worktree']);
export const automationRunStatusSchema = z.enum([
  'queued',
  'starting',
  'running',
  'completed',
  'failed',
]);
export const automationTriggerSchema = z.enum(['schedule', 'manual']);

export const automationTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('new-session'),
    /** Who does the runs, on its own model, level, instructions and memory. */
    teammateId: nonEmptyStr.optional(),
  }),
  z.object({ kind: z.literal('existing-session'), appSessionId: z.string().trim().min(1) }),
]);

export const automationFilesSchema = z.array(z.string().min(1).max(4096)).max(16);

export const automationScheduleInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), runAt: finiteNum }),
  z.object({ kind: z.literal('hourly'), minute: boundedInt(0, 59) }),
  z.object({ kind: z.literal('daily'), time: z.string() }),
  z.object({ kind: z.literal('weekdays'), time: z.string() }),
  z.object({ kind: z.literal('weekly'), weekday: boundedInt(0, 6), time: z.string() }),
  z.object({ kind: z.literal('cron'), expression: z.string() }),
]);

const validTimeStr = z.string().refine(isValidTime);
export const automationScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), runAt: finiteNum }),
  z.object({ kind: z.literal('hourly'), minute: boundedInt(0, 59) }),
  z.object({ kind: z.literal('daily'), time: validTimeStr }),
  z.object({ kind: z.literal('weekdays'), time: validTimeStr }),
  z.object({ kind: z.literal('weekly'), weekday: boundedInt(0, 6), time: validTimeStr }),
  z.object({
    kind: z.literal('cron'),
    expression: z.string().refine((expr) => parseCronExpression(expr).ok),
  }),
]);

export const automationInputSchema = z.object({
  title: z.string(),
  prompt: z.string(),
  target: automationTargetSchema.optional(),
  files: automationFilesSchema.optional(),
  workspaceCwd: z.string().nullable().optional(),
  executionMode: automationExecutionModeSchema.optional(),
  enabled: z.boolean().optional(),
  schedule: automationScheduleInputSchema,
  timezone: z.string().optional(),
  modelId: z.string().nullable().optional(),
  reasoningEffort: reasoningEffortSchema.nullable().optional(),
  autonomy: autonomySchema.optional(),
});

export const automationCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('automations.list'), requestId: z.string() }),
  z.object({
    type: z.literal('automations.create'),
    requestId: z.string(),
    input: automationInputSchema,
  }),
  z.object({
    type: z.literal('automations.update'),
    requestId: z.string(),
    id: z.string(),
    patch: automationInputSchema.partial(),
  }),
  z.object({ type: z.literal('automations.delete'), requestId: z.string(), id: z.string() }),
  z.object({
    type: z.literal('automations.setEnabled'),
    requestId: z.string(),
    id: z.string(),
    enabled: z.boolean(),
  }),
  z.object({ type: z.literal('automations.runNow'), requestId: z.string(), id: z.string() }),
  z.object({
    type: z.literal('automations.confirmProposal'),
    requestId: z.string(),
    id: z.string(),
    input: automationInputSchema.optional(),
  }),
]);

const draftSharedFields = {
  title: z.string(),
  prompt: z.string(),
  target: automationTargetSchema,
  files: automationFilesSchema,
  workspaceCwd: z.string().nullable(),
  executionMode: automationExecutionModeSchema,
  timezone: z.string().refine(isValidTimeZone),
  modelId: z.string().nullable(),
  reasoningEffort: reasoningEffortSchema.nullable(),
  autonomy: autonomySchema,
};

export const normalizedAutomationInputSchema = z.object({
  ...draftSharedFields,
  enabled: z.boolean(),
  schedule: automationScheduleSchema,
});

export const automationSchema = normalizedAutomationInputSchema.extend({
  id: nonEmptyStr,
  nextRunAt: finiteNum.nullable(),
  lastRunAt: finiteNum.nullable(),
  lastRunStatus: automationRunStatusSchema.nullable(),
  lastRunError: z.string().nullable(),
  lastRunDurationMs: finiteNum.nullable(),
  lastAppSessionId: nonEmptyStr.nullable(),
  completedAt: finiteNum.nullable(),
  createdAt: finiteNum,
  updatedAt: finiteNum,
});

export const automationRunSnapshotSchema = z.object({
  id: nonEmptyStr,
  ...draftSharedFields,
});

export const automationRunSchema = z.object({
  id: nonEmptyStr,
  automationId: nonEmptyStr,
  automation: automationRunSnapshotSchema,
  scheduledAt: finiteNum,
  requestedAt: finiteNum,
  trigger: automationTriggerSchema,
  status: automationRunStatusSchema,
  startedAt: finiteNum.nullable(),
  finishedAt: finiteNum.nullable(),
  clientRef: z.string().nullable(),
  appSessionId: nonEmptyStr.nullable(),
  resolvedCwd: z.string().nullable(),
  error: z.string().nullable(),
  effectiveModelId: z.string().nullable(),
  effectiveReasoningEffort: reasoningEffortSchema.nullable(),
  selectionVerified: z.boolean().nullable(),
});

export const automationProposalStatusSchema = z.enum(['draft', 'confirmed']);
export const automationProposalMissingFieldSchema = z.enum(['modelId', 'reasoningEffort']);

export const automationProposalSchema = z.object({
  id: nonEmptyStr,
  sourceAppSessionId: nonEmptyStr,
  draft: normalizedAutomationInputSchema,
  status: automationProposalStatusSchema,
  missingFields: z.array(automationProposalMissingFieldSchema),
  automationId: nonEmptyStr.nullable(),
  createdAt: finiteNum,
  updatedAt: finiteNum,
  confirmedAt: finiteNum.nullable(),
});

export const automationSessionOriginSchema = z.object({
  automationId: nonEmptyStr,
  automationTitle: z.string(),
  runId: nonEmptyStr,
  trigger: automationTriggerSchema,
});

export const automationSchedulerStatusSchema = z.object({
  ready: z.boolean(),
  nextWakeAt: finiteNum.nullable(),
  activeRunId: nonEmptyStr.nullable(),
});

export const automationSnapshotSchema = z.object({
  automations: z.array(automationSchema),
  runs: z.array(automationRunSchema),
  proposals: z.array(automationProposalSchema),
  sessionOrigins: z
    .record(z.string(), automationSessionOriginSchema)
    .transform(
      (value): Partial<Record<string, z.infer<typeof automationSessionOriginSchema>>> => value,
    ),
  queuedRunCount: nonNegInt,
  activeRunCount: nonNegInt,
  scheduler: automationSchedulerStatusSchema,
});

export const automationBridgeEventSchema = z.union([
  z.object({ type: z.literal('automations.snapshot'), snapshot: automationSnapshotSchema }),
  z.object({
    type: z.literal('automations.result'),
    requestId: z.string(),
    ok: z.literal(true),
    runId: z.string().optional(),
  }),
  z.object({
    type: z.literal('automations.result'),
    requestId: z.string(),
    ok: z.literal(false),
    error: z.string(),
  }),
]);

export function isAutomationTarget(
  value: unknown,
): value is z.infer<typeof automationTargetSchema> {
  return automationTargetSchema.safeParse(value).success;
}

export function isAutomationFiles(value: unknown): value is string[] {
  return automationFilesSchema.safeParse(value).success;
}
