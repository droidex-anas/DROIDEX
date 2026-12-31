import { automationTeammateId } from '@droidex/protocol';
import { automationFilesSchema, automationTargetSchema } from '@droidex/protocol/wire';
import { clip } from '../clipText.js';
import { randomUUID } from 'node:crypto';
import { assertTimeZone, nextAutomationRun, validateSchedule } from './schedule.js';
import type {
  Automation,
  AutomationAutonomy,
  AutomationInput,
  AutomationProposalMissingField,
  AutomationReasoningEffort,
  NormalizedAutomationInput,
} from '@droidex/protocol';

const MODEL_SELECTION_REQUIRED =
  'Choose a model and reasoning level from the DROIDEX model selector before running this automation.';

const TEAMMATE_REMOVED = 'Its teammate was removed. Choose who does it, then turn it on.';

const DEFAULT_AUTONOMY: AutomationAutonomy = 'low';
export const PAUSED_AFTER_FAILURES =
  'Paused after 3 consecutive failed runs. Turn it back on after fixing the issue.';

const MAX_TITLE_LENGTH = 120;
const MAX_PROMPT_LENGTH = 20_000;

export interface ModelSelection {
  modelId: string | null;
  reasoningEffort: AutomationReasoningEffort | null;
  target?: AutomationInput['target'];
}

export function normalizeAutomationInput(input: AutomationInput): NormalizedAutomationInput {
  const title = clip(input.title.trim(), MAX_TITLE_LENGTH);
  const prompt = input.prompt.trim();
  if (!title) throw new Error('Automation title is required.');
  if (!prompt && !input.files?.length)
    throw new Error('Automation instructions or attachments are required.');
  if (prompt.length > MAX_PROMPT_LENGTH)
    throw new Error('Automation instructions must be at most 20,000 characters.');
  validateSchedule(input.schedule);
  const target = automationTargetSchema.parse(input.target ?? { kind: 'new-session' });
  const files = automationFilesSchema.parse(input.files ?? []);
  if (target.kind === 'existing-session' && input.schedule.kind !== 'once') {
    throw new Error('Messages scheduled for an existing session must run once.');
  }
  const timezone = (input.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone).trim();
  assertTimeZone(timezone);
  const workspaceCwd = nonBlankOrNull(input.workspaceCwd);
  const reasoningEffort = input.reasoningEffort ?? null;
  if (!isReasoningEffort(reasoningEffort)) {
    throw new Error('Choose a reasoning level supported by DROIDEX.');
  }
  const autonomy = input.autonomy ?? DEFAULT_AUTONOMY;
  if (!isAutonomy(autonomy)) {
    throw new Error('Choose an autonomy level supported by DROIDEX.');
  }
  // A teammate brings its own model and level, so none is kept that says otherwise.
  const byTeammate = automationTeammateId(target) !== undefined;
  return {
    title,
    prompt,
    target,
    files,
    workspaceCwd,
    executionMode: workspaceCwd && input.executionMode === 'worktree' ? 'worktree' : 'local',
    enabled: input.enabled !== false,
    schedule: input.schedule,
    timezone,
    modelId: byTeammate ? null : trimmedOrNull(input.modelId),
    reasoningEffort: byTeammate ? null : reasoningEffort,
    autonomy: byTeammate ? DEFAULT_AUTONOMY : autonomy,
  };
}

/**
 * An enabled schedule must have a next occurrence. A past one-time instant is
 * backdating, not a catch-up: catch-up only applies to a time that was future
 * when it was saved.
 */
export function assertEnabledScheduleHasNextRun(
  input: Pick<NormalizedAutomationInput, 'enabled' | 'schedule' | 'timezone'>,
  now: number,
): void {
  if (!input.enabled) return;
  if (nextAutomationRun(input.schedule, input.timezone, now) !== null) return;
  throw new Error(
    input.schedule.kind === 'once'
      ? 'Choose a future date and time.'
      : 'This schedule has no upcoming run.',
  );
}

export function createAutomationRecord(
  normalized: NormalizedAutomationInput,
  now: number,
): Automation {
  assertEnabledScheduleHasNextRun(normalized, now);
  return {
    id: randomUUID(),
    ...normalized,
    nextRunAt: normalized.enabled
      ? nextAutomationRun(normalized.schedule, normalized.timezone, now)
      : null,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    lastRunDurationMs: null,
    lastAppSessionId: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function hasModelSelection(value: ModelSelection): value is {
  modelId: string;
  reasoningEffort: AutomationReasoningEffort;
} {
  return Boolean(value.modelId && value.reasoningEffort);
}

/** What decides whether an automation's runs can start. */
export type RunSetup = Pick<NormalizedAutomationInput, 'target' | 'modelId' | 'reasoningEffort'>;

/** Why runs of this automation cannot start, or null. */
export function setupIssue(value: RunSetup, hasTeammate: (id: string) => boolean): string | null {
  if (value.target.kind === 'existing-session') return null;
  const { teammateId } = value.target;
  if (teammateId) return hasTeammate(teammateId) ? null : TEAMMATE_REMOVED;
  return hasModelSelection(value) ? null : MODEL_SELECTION_REQUIRED;
}

/**
 * A message into an existing chat reads as the user's own and runs at that chat's
 * level, and a teammate runs at the level the user gave it.
 */
export function assertBotMayRun({
  autonomy,
  target,
}: Pick<AutomationInput, 'autonomy' | 'target'>): void {
  if (
    autonomy === 'high' ||
    autonomy === 'bypass' ||
    target?.kind === 'existing-session' ||
    target?.teammateId
  )
    throw new Error(
      'Only the user can set, change or start an automation that runs at High, is done by a teammate or writes into an existing chat, in Automations.',
    );
}

export function assertModelSelection(value: ModelSelection): asserts value is {
  modelId: string;
  reasoningEffort: AutomationReasoningEffort;
} {
  if (!hasModelSelection(value)) throw new Error(MODEL_SELECTION_REQUIRED);
}

export function missingProposalFields(value: ModelSelection): AutomationProposalMissingField[] {
  if (value.target?.kind === 'existing-session' || value.target?.teammateId) return [];
  const missing: AutomationProposalMissingField[] = [];
  if (!value.modelId) missing.push('modelId');
  if (!value.reasoningEffort) missing.push('reasoningEffort');
  return missing;
}

/** Accepts `null` as well: a proposal may exist before a level is chosen. */
export function isReasoningEffort(value: unknown): value is AutomationReasoningEffort | null {
  return (
    value === 'off' ||
    value === 'none' ||
    value === 'minimal' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max' ||
    value === 'ultra' ||
    value === 'dynamic' ||
    value === null
  );
}

export function isAutonomy(value: unknown): value is AutomationAutonomy {
  return (
    value === 'off' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'bypass'
  );
}

export function trimmedOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function nonBlankOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value.trim() === '') return null;
  return value;
}
