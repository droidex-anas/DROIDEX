import { PROJECT_TASK_STATES } from '@droidex/protocol';
import type { ProjectFileEntry, ProjectView } from '@droidex/protocol';
import { isProviderKind } from '../features/providers/wireValidation';

const TASK_STATES: ReadonlySet<string> = new Set(PROJECT_TASK_STATES);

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
    isRecord(value.lead) &&
    isProviderKind(value.lead.provider) &&
    optional(value.lead.modelId, nonEmptyString) &&
    optional(value.lead.appSessionId, nonEmptyString) &&
    Array.isArray(value.tasks) &&
    value.tasks.every(isProjectTask) &&
    finiteNumber(value.createdAt) &&
    finiteNumber(value.updatedAt) &&
    optional(value.archivedAt, finiteNumber)
  );
}

function isProjectTask(value: unknown): boolean {
  return (
    isRecord(value) &&
    nonEmptyString(value.id) &&
    optional(value.workerAppSessionId, nonEmptyString) &&
    typeof value.state === 'string' &&
    TASK_STATES.has(value.state)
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
