import {
  type BridgeFeature,
  type SessionSummary,
  type ReasoningEffort,
  DROID_PROFILES,
  PROJECT_TOOL_SETS,
  PROVIDER_KINDS,
  SESSION_PURPOSES,
  botSessionMetadataValid,
} from '@droidex/protocol';

import { AUTONOMY_LEVELS } from './providers/sessionAutonomy.js';
import { objectValue, stringValue } from './values.js';

interface PersistedSessionFileSummary {
  cacheVersion: typeof SESSION_FILE_SUMMARY_CACHE_VERSION;
  summary: SessionSummary;
}

// Bump when admission or summary rules change so cached rows are rebuilt.
export const SESSION_FILE_SUMMARY_CACHE_VERSION = 5;

export const SESSION_FILE_REASONING_EFFORTS: Record<ReasoningEffort, true> = {
  off: true,
  none: true,
  minimal: true,
  low: true,
  medium: true,
  high: true,
  xhigh: true,
  max: true,
  ultra: true,
  persistent: true,
  dynamic: true,
};

export function parseCachedSessionSummary(raw: unknown): SessionSummary | null | undefined {
  if (raw === null) return null;
  const cached = readCachedSummary(raw);
  return cached?.cacheVersion === SESSION_FILE_SUMMARY_CACHE_VERSION ? cached.summary : undefined;
}

// Upgrade a valid summary cached by an earlier DROIDEX version so retained
// app-owned chats whose raw transcripts are gone survive a cache version bump.
export function migrateCachedSessionSummary(raw: unknown): SessionSummary | undefined {
  const cached = readCachedSummary(raw);
  if (!cached) return undefined;
  const { cacheVersion, summary } = cached;
  return typeof cacheVersion === 'number' &&
    Number.isSafeInteger(cacheVersion) &&
    cacheVersion >= 1 &&
    cacheVersion < SESSION_FILE_SUMMARY_CACHE_VERSION
    ? summary
    : undefined;
}

function readCachedSummary(
  raw: unknown,
): { cacheVersion: unknown; summary: SessionSummary } | undefined {
  const text = stringValue(raw);
  if (text === undefined) return undefined;
  try {
    const cached = objectValue(JSON.parse(text));
    const summary = withoutMission(objectValue(cached?.summary));
    return cached && isSessionSummary(summary)
      ? { cacheVersion: cached.cacheVersion, summary }
      : undefined;
  } catch {
    return undefined;
  }
}

// Mission Control wrote its own purpose and mode. Its chats open as ordinary
// ones. Remove this when upgrades from 1.8.0 and earlier are no longer supported.
function withoutMission(
  summary: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (summary?.interactionMode !== 'agi' && summary?.sessionPurpose !== 'mission-control')
    return summary;
  return {
    ...summary,
    sessionPurpose: summary.sessionPurpose === 'mission-control' ? 'chat' : summary.sessionPurpose,
    interactionMode: summary.interactionMode === 'agi' ? 'auto' : summary.interactionMode,
    features: [],
  };
}

export function serializeCachedSessionSummary(summary: SessionSummary | null): string | null {
  if (summary === null) return null;
  const cached: PersistedSessionFileSummary = {
    cacheVersion: SESSION_FILE_SUMMARY_CACHE_VERSION,
    summary,
  };
  return JSON.stringify(cached);
}

function isSessionSummary(value: unknown): value is SessionSummary {
  const summary = objectValue(value);
  if (!summary) return false;
  return hasRequiredSummaryFields(summary) && hasOptionalSummaryFields(summary);
}

function hasRequiredSummaryFields(summary: Record<string, unknown>): boolean {
  const { provider, sessionPurpose, interactionMode, role, autonomy, phase, features } = summary;
  return (
    strings(summary, ['appSessionId', 'title', 'goal', 'cwd']) &&
    // A row cached before the provider binding existed is rebuilt from its
    // session file rather than published without one.
    oneOf(provider, PROVIDER_KINDS) &&
    oneOf(sessionPurpose, SESSION_PURPOSES) &&
    oneOf(interactionMode, ['auto', 'spec']) &&
    oneOf(role, ['primary', 'user']) &&
    oneOf(autonomy, AUTONOMY_LEVELS) &&
    oneOf(phase, ['intake', 'running', 'paused', 'completed', 'failed']) &&
    finiteNumbers(summary, ['tokensIn', 'tokensOut', 'contextTokens', 'createdAt', 'updatedAt']) &&
    Array.isArray(features) &&
    features.every(isBridgeFeature)
  );
}

function hasOptionalSummaryFields(summary: Record<string, unknown>): boolean {
  const { streaming, compactedFromProviderSessionIds } = summary;
  return (
    optionalString(summary, [
      'providerSessionId',
      'resumeId',
      'modelId',
      'compactionModel',
      'contextUpdatedAt',
    ]) &&
    optionalRecordKeyOf(summary, 'reasoningEffort', SESSION_FILE_REASONING_EFFORTS) &&
    optionalRecordOneOf(summary, 'contextAccuracy', ['exact', 'estimated']) &&
    optionalRecordOneOf(summary, 'workspaceKind', ['folder', 'none']) &&
    optionalRecordOneOf(summary, 'canvasTools', ['v2', 'none']) &&
    optionalRecordOneOf(summary, 'projectTools', PROJECT_TOOL_SETS) &&
    botSessionMetadataValid(summary) &&
    optionalRecordOneOf(summary, 'droidProfile', DROID_PROFILES) &&
    optionalFiniteNumber(summary, [
      'queuedSends',
      'contextRemainingTokens',
      'maxContextTokens',
      'compactionTokenLimit',
      'autoCompactions',
    ]) &&
    (streaming === undefined || typeof streaming === 'boolean') &&
    (summary.ultracode === undefined || typeof summary.ultracode === 'boolean') &&
    (summary.fastMode === undefined || typeof summary.fastMode === 'boolean') &&
    (summary.projectThread === undefined || summary.projectThread === true) &&
    (summary.contextWindowTokens === undefined ||
      summary.contextWindowTokens === 200000 ||
      summary.contextWindowTokens === 1000000) &&
    (compactedFromProviderSessionIds === undefined || stringArray(compactedFromProviderSessionIds))
  );
}

function optionalRecordOneOf(
  value: Record<string, unknown>,
  key: string,
  choices: readonly string[],
): boolean {
  return value[key] === undefined || oneOf(value[key], choices);
}

function isBridgeFeature(value: unknown): value is BridgeFeature {
  const feature = objectValue(value);
  if (!feature) return false;
  const { status, preconditions, expectedBehavior, verificationSteps, fulfills, milestone } =
    feature;
  return (
    strings(feature, ['id', 'description', 'skillName']) &&
    oneOf(status, ['pending', 'in_progress', 'completed', 'cancelled']) &&
    stringArray(preconditions) &&
    stringArray(expectedBehavior) &&
    stringArray(verificationSteps) &&
    (fulfills === undefined || stringArray(fulfills)) &&
    (milestone === undefined || typeof milestone === 'string')
  );
}

function strings(record: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => typeof record[key] === 'string');
}

function finiteNumbers(record: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => typeof record[key] === 'number' && Number.isFinite(record[key]));
}

function optionalString(record: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => record[key] === undefined || typeof record[key] === 'string');
}

function optionalFiniteNumber(record: Record<string, unknown>, keys: string[]): boolean {
  return keys.every(
    (key) =>
      record[key] === undefined ||
      (typeof record[key] === 'number' && Number.isFinite(record[key])),
  );
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && allowed.some((item) => item === value);
}

function optionalRecordKeyOf<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: Record<T, true>,
): boolean {
  const value = record[key];
  return value === undefined || (typeof value === 'string' && Object.hasOwn(allowed, value));
}
