import type {
  ModelInfo,
  ReasoningEffort,
  Automation,
  AutomationRun,
  AutomationSchedule,
} from '@droidex/protocol';
import { parseCronExpression } from '@droidex/protocol';
import { AUTONOMY_DESCRIPTIONS, AUTONOMY_LABELS, AUTONOMY_LEVELS } from '../../lib/autonomy';
import { withPastedTexts } from '../../lib/pastedText';
import type { WorkspaceScope } from '../../lib/workspaces';
import { promptAsDraft } from '../composer-drafts/composerDrafts';
import { reasoningForModel, validateAutomationModelSelection } from './modelSelection';
import type { AutomationDraft, AutomationEditorState } from './types';

export const WEEKDAYS: readonly string[] = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export const AUTOMATION_AUTONOMY_OPTIONS = AUTONOMY_LEVELS.map((level) => ({
  value: level,
  label: AUTONOMY_LABELS[level],
  detail: AUTONOMY_DESCRIPTIONS[level],
  danger: level === 'bypass',
}));

export const REPEAT_OPTIONS = [
  { value: 'once', label: 'Once' },
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'cron', label: 'Custom schedule' },
] as const;

export const CHECKOUT_OPTIONS = [
  {
    value: 'local',
    label: 'Current workspace',
    detail: 'Runs in the selected checkout',
  },
  {
    value: 'worktree',
    label: 'Isolated worktree',
    detail: 'Creates a clean detached checkout for the run',
  },
] as const;

export const AUTOMATION_SETUP_PROMPT = `Let's set up a DROIDEX automation together. Ask me what task should run, which workspace it should use, whether code-changing work needs an isolated worktree, the timezone, and exactly when it should run. The current chat's model, reasoning, and autonomy should be inherited unless I explicitly choose different ones.

After I confirm the important details, call automation_propose. DROIDEX will render a native review card inside this chat with the complete schedule and Edit details / Confirm automation actions. Do not use browser tools, app control, shell cron, or launchd. Do not claim the automation is active until I confirm the card. Use automation_create only when I explicitly ask to skip review and this chat is already in High autonomy; otherwise use automation_propose. Use automation_list, automation_update, automation_set_enabled, automation_run_now, or automation_delete for later changes. Each real run opens as a DROIDEX chat and is tracked as queued, starting, running, completed, or failed.`;

export function defaultAutomationDraft(
  workspaceCwd: string | null,
  modelId: string | null = null,
  reasoningEffort: ReasoningEffort | null = null,
): AutomationDraft {
  return {
    title: '',
    prompt: '',
    target: { kind: 'new-session' },
    files: [],
    workspaceCwd,
    executionMode: workspaceCwd ? 'worktree' : 'local',
    enabled: true,
    schedule: { kind: 'daily', time: nextHourTime() },
    timezone: deviceTimeZone(),
    modelId,
    reasoningEffort,
    autonomy: 'low',
  };
}

export function resolveAutomationModelDefaults(
  catalog: ModelInfo[],
  preferredModelId: string | null | undefined,
  preferredReasoning: ReasoningEffort | null | undefined,
): { modelId: string | null; reasoningEffort: ReasoningEffort | null } {
  const models = catalog.filter((candidate) => !candidate.unavailableReason);
  const model =
    models.find((candidate) => candidate.id === preferredModelId) ??
    models.find((candidate) => candidate.isDefault) ??
    models.at(0);
  if (!model) return { modelId: null, reasoningEffort: preferredReasoning ?? null };
  return {
    modelId: model.id,
    reasoningEffort: reasoningForModel(model, preferredReasoning),
  };
}

function automationToDraft(automation: Automation): AutomationDraft {
  return {
    title: automation.title,
    prompt: automation.prompt,
    target: automation.target,
    files: automation.files,
    workspaceCwd: automation.workspaceCwd,
    executionMode: automation.executionMode,
    enabled: automation.enabled,
    schedule: automation.schedule,
    timezone: automation.timezone,
    modelId: automation.modelId,
    reasoningEffort: automation.reasoningEffort,
    autonomy: automation.autonomy,
  };
}

/** The edited draft as it is saved: its words and the texts beside them, one prompt again. */
export function editedAutomationDraft({
  draft,
  pastedTexts,
}: AutomationEditorState): AutomationDraft {
  return { ...draft, prompt: withPastedTexts(draft.prompt.trim(), pastedTexts) };
}

export function editAutomationState(
  automation: Automation,
  defaults: { modelId: string | null; reasoningEffort: ReasoningEffort | null },
): AutomationEditorState {
  const draft = automationToDraft(automation);
  if (draft.target.kind === 'new-session') {
    draft.modelId ??= defaults.modelId;
    draft.reasoningEffort ??= defaults.reasoningEffort;
  }
  const { text, pastedTexts } = promptAsDraft(draft.prompt);
  const split = {
    opening: crypto.randomUUID(),
    mode: 'edit' as const,
    automation,
    draft: { ...draft, prompt: text },
    pastedTexts,
  };
  // A prompt that would not join back as it was written is edited as written.
  // Only the space between a lone skill and what it is given may become a blank line.
  return editedAutomationDraft(split).prompt === draft.prompt.replace(/^(\/\S+) (?=<)/, '$1\n\n')
    ? split
    : { ...split, draft, pastedTexts: [] };
}

export function validateAutomationDraft(
  draft: AutomationDraft,
  models: readonly ModelInfo[],
): string | null {
  if (!draft.title.trim()) return 'Add a title.';
  if (!draft.prompt.trim() && draft.files.length === 0) return 'Describe what DROIDEX should do.';
  if (draft.target.kind === 'existing-session') {
    if (!draft.target.appSessionId.trim()) return 'Choose a session.';
    if (draft.schedule.kind !== 'once') return 'Scheduled prompts are sent once.';
  } else if (!draft.target.teammateId) {
    const modelIssue = validateAutomationModelSelection(
      models,
      draft.modelId,
      draft.reasoningEffort,
    );
    if (modelIssue) return modelIssue;
  }
  if (!isTimeZone(draft.timezone)) return 'Choose a valid timezone.';
  switch (draft.schedule.kind) {
    case 'once':
      if (!Number.isFinite(draft.schedule.runAt) || draft.schedule.runAt <= Date.now()) {
        return 'Choose a future date and time.';
      }
      break;
    case 'hourly':
      if (draft.schedule.minute < 0 || draft.schedule.minute > 59) return 'Choose a valid minute.';
      break;
    case 'daily':
    case 'weekdays':
      if (!validTime(draft.schedule.time)) return 'Choose a valid time.';
      break;
    case 'weekly':
      if (
        !validTime(draft.schedule.time) ||
        draft.schedule.weekday < 0 ||
        draft.schedule.weekday > 6
      ) {
        return 'Choose a weekday and time.';
      }
      break;
    case 'cron': {
      const cronIssue = cronExpressionIssue(draft.schedule.expression);
      if (cronIssue) return cronIssue;
      break;
    }
  }
  return null;
}

export function automationWorkspaceIssue(
  draft: AutomationDraft,
  workspaceScopes: readonly WorkspaceScope[],
  workspaceScopesReady: boolean,
): string | null {
  if (draft.target.kind === 'existing-session') return null;
  const cwd = draft.workspaceCwd;
  if (cwd === null) return null;
  if (!workspaceScopesReady) return 'Checking whether the selected workspace is available.';
  if (workspaceScopes.some((scope) => scope.cwd === cwd)) return null;
  return `${workspaceLabel(cwd)} is no longer available. Choose a workspace or select No workspace.`;
}

const CRON_FIELD_LABELS = {
  minute: 'minute',
  hour: 'hour',
  dayOfMonth: 'day of month',
  month: 'month',
  dayOfWeek: 'weekday',
};

export function cronExpressionIssue(expression: string): string | null {
  const result = parseCronExpression(expression);
  if (result.ok) return null;
  const { issue } = result;
  if (issue.kind === 'field-count') return 'Use a five-field cron expression.';
  return `“${issue.source}” is not a valid cron ${CRON_FIELD_LABELS[issue.field]} field.`;
}

/** The N of a schedule that comes every N minutes, which cron alone can say. It starts over each hour. */
export function minutesBetween(schedule: AutomationSchedule): number | undefined {
  if (schedule.kind !== 'cron') return undefined;
  const every = Number(/^\*\/(\d+)(?: \*){4}$/.exec(schedule.expression)?.[1]);
  return every > 1 && 60 % every === 0 ? every : undefined;
}

export function formatSchedule(schedule: AutomationSchedule, timezone?: string): string {
  switch (schedule.kind) {
    case 'once':
      return `Once · ${formatDateTime(schedule.runAt, timezone)}`;
    case 'hourly':
      return schedule.minute === 0
        ? 'Every hour'
        : `Every hour at :${String(schedule.minute).padStart(2, '0')}`;
    case 'daily':
      return `Daily at ${formatTime(schedule.time)}`;
    case 'weekdays':
      return `Weekdays at ${formatTime(schedule.time)}`;
    case 'weekly':
      return `${WEEKDAYS[schedule.weekday]} at ${formatTime(schedule.time)}`;
    case 'cron': {
      const minutes = minutesBetween(schedule);
      return minutes
        ? `Every ${String(minutes)} minutes`
        : `Custom schedule · ${schedule.expression}`;
    }
  }
}

export function formatNextRun(
  nextRunAt: number | null,
  completedAt: number | null,
  timezone?: string,
): string {
  if (nextRunAt !== null) return `Next ${formatDateTime(nextRunAt, timezone)}`;
  if (completedAt !== null) return `Finished ${formatDateTime(completedAt, timezone)}`;
  return 'No upcoming run';
}

export function latestRunsByAutomation(runs: AutomationRun[]): Map<string, AutomationRun> {
  const byAutomation = new Map<string, AutomationRun>();
  for (const run of runs) {
    const previous = byAutomation.get(run.automationId);
    if (!previous || previous.requestedAt < run.requestedAt) {
      byAutomation.set(run.automationId, run);
    }
  }
  return byAutomation;
}

export function isAutomationRunActive(run: Pick<AutomationRun, 'status'> | undefined): boolean {
  return run?.status === 'queued' || run?.status === 'starting' || run?.status === 'running';
}

export function formatAutomationRunStatus(
  run: AutomationRun | undefined,
  now = Date.now(),
): string {
  if (!run) return 'Never run';
  switch (run.status) {
    case 'queued':
      return run.trigger === 'manual' ? 'Queued to run now' : 'Queued';
    case 'starting':
      return `Starting${run.startedAt ? ` · ${formatDuration(now - run.startedAt)}` : ''}`;
    case 'running':
      return `Running · ${formatDuration(now - (run.startedAt ?? now))}`;
    case 'completed': {
      const finished = run.finishedAt ?? run.requestedAt;
      if (run.automation.target.kind === 'existing-session') {
        return `Delivered ${formatRelativeTime(finished, now)}`;
      }
      const duration =
        run.startedAt === null ? '' : ` · ${formatDuration(finished - run.startedAt)}`;
      return `Completed ${formatRelativeTime(finished, now)}${duration}`;
    }
    case 'failed':
      return `Failed ${formatRelativeTime(run.finishedAt ?? run.requestedAt, now)}`;
  }
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  if (minutes < 60)
    return remaining ? `${String(minutes)}m ${String(remaining)}s` : `${String(minutes)}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes ? `${String(hours)}h ${String(remainingMinutes)}m` : `${String(hours)}h`;
}

export function workspaceLabel(cwd: string | null): string {
  if (!cwd) return 'No workspace';
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;
}

export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

let cachedTimeZoneOptions: { value: string; label: string; keywords: string }[] | null = null;

export function timeZoneOptions() {
  cachedTimeZoneOptions ??= [
    ...new Set(['UTC', deviceTimeZone(), ...Intl.supportedValuesOf('timeZone')]),
  ].map((timezone) => ({
    value: timezone,
    label: timezone
      .split('/')
      .map((part) => part.replaceAll('_', ' '))
      .join(' / '),
    keywords: timezone,
  }));
  return cachedTimeZoneOptions;
}

export function zonedInputParts(epochMs: number, timezone: string) {
  const parts = new Map(
    zonedPartsFormatters(timezone)
      .formatToParts(epochMs)
      .map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.get('year')),
    month: Number(parts.get('month')),
    day: Number(parts.get('day')),
    hour: Number(parts.get('hour')),
    minute: Number(parts.get('minute')),
  };
}

export interface ZonedInput {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export type InvalidScheduleInput =
  | { kind: 'date'; parts: ZonedInput; text: string }
  | { kind: 'time'; parts: ZonedInput };

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * Instant for a wall-clock time in `timezone`, verified by formatting the result
 * back. Around a DST change two offsets are in play, so both are tried: an
 * ambiguous time (fall back) resolves to its first occurrence. A time inside a
 * spring-forward gap does not exist on that clock, so it is rejected.
 */
export function epochFromZonedInput(input: ZonedInput, timezone: string): number | null {
  const wallUtc = utcFromZonedInput(input);
  const earlier = wallUtc - zoneOffsetMs(wallUtc - DAY_MS, timezone);
  const later = wallUtc - zoneOffsetMs(wallUtc + DAY_MS, timezone);
  if (utcFromZonedInput(zonedInputParts(earlier, timezone)) === wallUtc) return earlier;
  if (utcFromZonedInput(zonedInputParts(later, timezone)) === wallUtc) return later;
  return null;
}

function utcFromZonedInput(input: ZonedInput): number {
  return Date.UTC(input.year, input.month - 1, input.day, input.hour, input.minute);
}

// A zone changes offset at most once within a day, so sampling ±24h from the
// requested wall time brackets any transition next to it.
function zoneOffsetMs(epochMs: number, timezone: string): number {
  return utcFromZonedInput(zonedInputParts(epochMs, timezone)) - epochMs;
}

export function changeOnceTimezone(
  schedule: Extract<AutomationSchedule, { kind: 'once' }>,
  fromTimezone: string,
  toTimezone: string,
  invalidInput: InvalidScheduleInput | null,
): {
  schedule: Extract<AutomationSchedule, { kind: 'once' }>;
  invalidInput: InvalidScheduleInput | null;
} {
  if (invalidInput?.kind === 'date') return { schedule, invalidInput };
  const parts = invalidInput?.parts ?? zonedInputParts(schedule.runAt, fromTimezone);
  const runAt = epochFromZonedInput(parts, toTimezone);
  return {
    schedule: { kind: 'once' as const, runAt: runAt ?? schedule.runAt },
    invalidInput: runAt === null ? { kind: 'time', parts } : null,
  };
}

// Recurring times are already wall clock in the automation's own timezone, so
// they are formatted as a fixed UTC instant: routing them through the device
// zone (or today's date) would shift the displayed hour across a DST boundary.
function formatTime(value: string): string {
  const [hourText = '0', minuteText = '0'] = value.split(':');
  return timeFormatter.format(Date.UTC(1970, 0, 1, Number(hourText), Number(minuteText)));
}

function formatDateTime(value: number, timezone?: string): string {
  return dateTimeFormatters(timezone ?? '').format(value);
}

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
  // Wall-clock strings must not be shifted, so they are formatted in UTC.
  timeZone: 'UTC',
});

// Automation lists re-render on a timer and the schedule math formats several
// instants per call, while building an Intl formatter is the expensive part of
// formatting. Each cache keeps one formatter per timezone, bounded because a
// user-supplied timezone list must not be able to grow it without limit.
const MAX_CACHED_FORMATTERS = 8;

const dateTimeFormatters = boundedFormatterCache((timezone) => ({
  ...(timezone ? { timeZone: timezone } : {}),
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
}));

const zonedPartsFormatters = boundedFormatterCache(
  (timezone) => ({
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }),
  'en-US-u-ca-gregory-nu-latn',
);

function boundedFormatterCache(
  options: (timezone: string) => Intl.DateTimeFormatOptions,
  locale?: string,
): (timezone: string) => Intl.DateTimeFormat {
  const cache = new Map<string, Intl.DateTimeFormat>();
  return (timezone) => {
    const cached = cache.get(timezone);
    if (cached) return cached;
    const formatter = new Intl.DateTimeFormat(locale, options(timezone));
    if (cache.size >= MAX_CACHED_FORMATTERS) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(timezone, formatter);
    return formatter;
  };
}

function formatRelativeTime(value: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - value) / 1_000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${String(seconds)}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${String(hours)}h ago`;
  const days = Math.round(hours / 24);
  return `${String(days)}d ago`;
}

function nextHourTime(): string {
  const date = new Date(Date.now() + 60 * 60 * 1_000);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function validTime(value: string): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  return !!match && Number(match[1]) <= 23 && Number(match[2]) <= 59;
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}
