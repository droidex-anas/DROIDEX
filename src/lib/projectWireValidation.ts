import {
  PROJECT_TASK_STATES,
  PROJECT_WAITING_KINDS,
  PROJECT_WORKER_STATES,
} from '@droidex/protocol';
import type {
  ProjectFileEntry,
  ProjectPlan,
  ProjectTaskView,
  ProjectView,
  ProjectWorkerView,
} from '@droidex/protocol';
import { isProviderKind } from '../features/providers/wireValidation';

const TASK_STATES: ReadonlySet<string> = new Set(PROJECT_TASK_STATES);
const WAITING_KINDS: ReadonlySet<string> = new Set(PROJECT_WAITING_KINDS);

export function isProjectEvent(value: Record<string, unknown>): boolean {
  switch (value.type) {
    case 'projects.snapshot':
      return Array.isArray(value.projects) && value.projects.every(isProjectView);
    case 'project.result':
      return isSettled(value, () => value.project === undefined || isProjectView(value.project));
    case 'project.files.result':
      return isSettled(
        value,
        () => Array.isArray(value.files) && value.files.every(isProjectFileEntry),
      );
    case 'project.plan.result':
      return isSettled(value, () => value.plan === null || isProjectPlan(value.plan));
    case 'project.file.result':
      return isSettled(
        value,
        () =>
          nonEmptyString(value.path) &&
          typeof value.content === 'string' &&
          nonEmptyString(value.version),
      );
    default:
      return false;
  }
}

function isSettled(value: Record<string, unknown>, succeeded: () => boolean): boolean {
  if (!nonEmptyString(value.requestId)) return false;
  if (value.ok === false) return nonEmptyString(value.error);
  return value.ok === true && succeeded();
}

function isProjectView(value: unknown): value is ProjectView {
  return (
    isRecord(value) &&
    nonEmptyString(value.id) &&
    nonEmptyString(value.name) &&
    typeof value.goal === 'string' &&
    nonEmptyString(value.cwd) &&
    nonEmptyString(value.folder) &&
    isProjectLead(value.lead) &&
    optional(value.earlierLeads, isEarlierLeads) &&
    distinctLeadChats(value) &&
    Array.isArray(value.tasks) &&
    value.tasks.every(isProjectTask) &&
    uniqueWorkerIds(value.tasks) &&
    Array.isArray(value.waiting) &&
    value.waiting.every(isWaitingItem) &&
    finiteNumber(value.createdAt) &&
    finiteNumber(value.updatedAt) &&
    optional(value.archivedAt, finiteNumber)
  );
}

function isProjectLead(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    isProviderKind(value.provider) &&
    optional(value.modelId, nonEmptyString) &&
    optional(value.appSessionId, nonEmptyString)
  );
}

function isEarlierLeads(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((lead) => isProjectLead(lead) && nonEmptyString(lead.appSessionId))
  );
}

// Each lead's chat appears once in the Project's conversation.
function distinctLeadChats(value: Record<string, unknown>): boolean {
  const earlier: unknown[] = Array.isArray(value.earlierLeads) ? value.earlierLeads : [];
  const ids = [...earlier, value.lead].flatMap((lead) =>
    isRecord(lead) && typeof lead.appSessionId === 'string' ? [lead.appSessionId] : [],
  );
  return new Set(ids).size === ids.length;
}

function isProjectTask(value: unknown): value is ProjectTaskView {
  return (
    isRecord(value) &&
    nonEmptyString(value.id) &&
    nonEmptyString(value.title) &&
    Array.isArray(value.workers) &&
    value.workers.every(isProjectWorker) &&
    optional(value.resolvedSummary, nonEmptyString) &&
    typeof value.state === 'string' &&
    TASK_STATES.has(value.state)
  );
}

// A worker id names one worker across the whole Project, not only within its task.
function uniqueWorkerIds(tasks: ProjectTaskView[]): boolean {
  const ids = tasks.flatMap((task) => task.workers.map(({ id }) => id));
  return new Set(ids).size === ids.length;
}

function isWaitingItem(value: unknown): boolean {
  return (
    isRecord(value) &&
    nonEmptyString(value.id) &&
    typeof value.kind === 'string' &&
    WAITING_KINDS.has(value.kind) &&
    optional(value.taskId, nonEmptyString) &&
    optional(value.workerId, isWorkerId) &&
    typeof value.text === 'string' &&
    Array.isArray(value.options) &&
    value.options.every((option) => typeof option === 'string') &&
    optional(value.requestId, nonEmptyString) &&
    optional(value.command, (command) => value.kind === 'gate' && nonEmptyString(command)) &&
    finiteNumber(value.createdAt)
  );
}

function isProjectPlan(value: unknown): value is ProjectPlan {
  return (
    isRecord(value) &&
    typeof value.goal === 'string' &&
    Array.isArray(value.tasks) &&
    value.tasks.every(
      (task) =>
        isRecord(task) &&
        nonEmptyString(task.id) &&
        typeof task.title === 'string' &&
        typeof task.owner === 'string' &&
        isProviderKind(task.harness) &&
        finiteNumber(task.order) &&
        optional(task.reviews, nonEmptyString) &&
        typeof task.doneWhen === 'string' &&
        Array.isArray(task.assumptions) &&
        task.assumptions.every((line) => typeof line === 'string'),
    )
  );
}

function isWorkerId(value: unknown) {
  return typeof value === 'string' && /^W[1-9]\d*$/.test(value);
}

function isProjectWorker(value: unknown): value is ProjectWorkerView {
  return (
    isRecord(value) &&
    isWorkerId(value.id) &&
    nonEmptyString(value.title) &&
    nonEmptyString(value.label) &&
    isProviderKind(value.harness) &&
    PROJECT_WORKER_STATES.some((state) => state === value.state) &&
    optional(value.modelId, nonEmptyString) &&
    optional(value.appSessionId, nonEmptyString) &&
    optional(value.pullRequestUrl, nonEmptyString) &&
    optional(value.sharedWorktreeFrom, isWorkerId) &&
    optional(value.lastReport, (report) => typeof report === 'string') &&
    optional(value.reportedAt, finiteNumber) &&
    optional(
      value.changedFiles,
      (count) => finiteNumber(count) && Number.isInteger(count) && count >= 0,
    ) &&
    optional(value.baseCommit, nonEmptyString)
  );
}

function isProjectFileEntry(value: unknown): value is ProjectFileEntry {
  return (
    isRecord(value) &&
    nonEmptyString(value.path) &&
    nonEmptyString(value.version) &&
    finiteNumber(value.updatedAt)
  );
}

function optional(value: unknown, check: (value: unknown) => boolean): boolean {
  return value === undefined || check(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
