import {
  arr,
  boundedInt,
  isBool,
  isNonEmptyStr,
  isNonNegInt,
  isNum,
  isStr,
  nullable,
  obj,
  oneOf,
  rec,
  tagged,
  type AutomationSchedule,
  type AutomationSnapshot,
  type AutomationTarget,
} from '@droidex/protocol';
import { normalizeAutonomy } from '../../lib/autonomy';
import { isReasoningEffort } from '../../lib/reasoningEffort';
import { cronExpressionIssue, isTimeZone, validTime } from './schedule';

const isRunStatus = oneOf(['queued', 'starting', 'running', 'completed', 'failed'] as const);
const isExecutionMode = oneOf(['local', 'worktree'] as const);
const isTrigger = oneOf(['schedule', 'manual'] as const);
const isNullStr = nullable(isStr);
const isNullNonEmptyStr = nullable(isNonEmptyStr);
const isNullNum = nullable(isNum);
const isNullEffort = nullable(isReasoningEffort);
const isValidTimeZone = (v: unknown): boolean => isStr(v) && isTimeZone(v);
const isValidTime = (v: unknown): boolean => isStr(v) && validTime(v);
const isAutonomy = (v: unknown): boolean => normalizeAutonomy(v) !== undefined;

export const isAutomationTarget = tagged<'kind', AutomationTarget>('kind', {
  'new-session': () => true,
  'existing-session': (v) => isNonEmptyStr(v['appSessionId']),
});

export function isAutomationFiles(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isNonEmptyStr);
}

const isAutomationSchedule = tagged<'kind', AutomationSchedule>('kind', {
  once: (v) => isNum(v['runAt']),
  hourly: (v) => boundedInt(0, 59)(v['minute']),
  daily: (v) => isValidTime(v['time']),
  weekdays: (v) => isValidTime(v['time']),
  weekly: (v) => boundedInt(0, 6)(v['weekday']) && isValidTime(v['time']),
  cron: (v) => isStr(v['expression']) && cronExpressionIssue(v['expression']) === null,
});

const draftSharedFields = {
  title: isStr,
  prompt: isStr,
  target: isAutomationTarget,
  files: isAutomationFiles,
  workspaceCwd: isNullStr,
  executionMode: isExecutionMode,
  timezone: isValidTimeZone,
  modelId: isNullStr,
  reasoningEffort: isNullEffort,
  autonomy: isAutonomy,
};

const isAutomationDraft = obj({
  ...draftSharedFields,
  enabled: isBool,
  schedule: isAutomationSchedule,
});

const isAutomation = obj({
  id: isNonEmptyStr,
  ...draftSharedFields,
  enabled: isBool,
  schedule: isAutomationSchedule,
  nextRunAt: isNullNum,
  lastRunAt: isNullNum,
  lastRunStatus: nullable(isRunStatus),
  lastRunError: isNullStr,
  lastRunDurationMs: isNullNum,
  lastAppSessionId: isNullNonEmptyStr,
  completedAt: isNullNum,
  createdAt: isNum,
  updatedAt: isNum,
});

const isAutomationRun = obj({
  id: isNonEmptyStr,
  automationId: isNonEmptyStr,
  automation: obj({ id: isNonEmptyStr, ...draftSharedFields }),
  scheduledAt: isNum,
  requestedAt: isNum,
  trigger: isTrigger,
  status: isRunStatus,
  startedAt: isNullNum,
  finishedAt: isNullNum,
  clientRef: isNullStr,
  appSessionId: isNullNonEmptyStr,
  resolvedCwd: isNullStr,
  error: isNullStr,
  effectiveModelId: isNullStr,
  effectiveReasoningEffort: isNullEffort,
  selectionVerified: nullable(isBool),
});

const isAutomationProposal = obj({
  id: isNonEmptyStr,
  sourceAppSessionId: isNonEmptyStr,
  draft: isAutomationDraft,
  status: oneOf(['draft', 'confirmed'] as const),
  missingFields: arr(oneOf(['modelId', 'reasoningEffort'] as const)),
  automationId: isNullNonEmptyStr,
  createdAt: isNum,
  updatedAt: isNum,
  confirmedAt: isNullNum,
});

const isSessionOrigin = obj({
  automationId: isNonEmptyStr,
  automationTitle: isStr,
  runId: isNonEmptyStr,
  trigger: isTrigger,
});

const isAutomationSnapshotShape = obj({
  automations: arr(isAutomation),
  runs: arr(isAutomationRun),
  proposals: arr(isAutomationProposal),
  sessionOrigins: rec(isSessionOrigin),
  queuedRunCount: isNonNegInt,
  activeRunCount: isNonNegInt,
  scheduler: obj({
    ready: isBool,
    nextWakeAt: isNullNum,
    activeRunId: isNullNonEmptyStr,
  }),
});

export function isAutomationSnapshot(value: unknown): value is AutomationSnapshot {
  return isAutomationSnapshotShape(value);
}
