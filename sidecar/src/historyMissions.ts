import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { BridgeFeature, ProgressEntry, SessionPhase } from '@droidex/protocol';
import {
  normalizeCompactionTokenLimit,
  normalizeCompactionTokenLimitPerModel,
} from './compaction.js';
import { errMsg } from './errors.js';
import type { FactoryDefaults, HistoricalSession, PersistedChildSession } from './history.js';
import { shouldIncludeCwd, type HistoricalSummaryFilter } from './historySummaryFilter.js';
import { readJson, readJsonLines } from './jsonFiles.js';
import { bridgeFeature } from './missionFeatures.js';
import { reasoningValue } from './modelCatalog.js';
import { DEFAULT_PROVIDER } from './providers/providerKind.js';
import { dateMs, firstNonEmpty, normalizeAutonomy, objectValue, stringValue } from './values.js';

export interface StoredMissionState {
  missionId?: string;
  baseSessionId?: string;
  state?: string;
  workingDirectory?: string;
  cwd?: string;
  workerSessionIds?: string[];
  createdAt?: string;
  updatedAt?: string;
}

interface StoredProgressEntry extends ProgressEntry {
  workerProviderSessionId?: string;
  spawnId?: string;
}

const STATE_TO_PHASE: Record<string, SessionPhase> = {
  initializing: 'initializing',
  running: 'running',
  paused: 'paused',
  orchestrator_turn: 'orchestrator_turn',
  completed: 'completed',
  failed: 'failed',
  awaiting_input: 'running',
};

export function readMissionState(dir: string): StoredMissionState {
  const raw = objectValue(readJson(join(dir, 'state.json'))) ?? {};
  const workerSessionIds = Array.isArray(raw.workerSessionIds)
    ? raw.workerSessionIds.filter((id): id is string => typeof id === 'string')
    : undefined;
  return {
    missionId: stringValue(raw.missionId),
    baseSessionId: stringValue(raw.baseSessionId),
    state: stringValue(raw.state),
    workingDirectory: stringValue(raw.workingDirectory),
    cwd: stringValue(raw.cwd),
    workerSessionIds,
    createdAt: stringValue(raw.createdAt),
    updatedAt: stringValue(raw.updatedAt),
  };
}

function missionWorkingDirectory(state: StoredMissionState): string {
  return firstNonEmpty(state.workingDirectory, state.cwd) ?? '';
}

export function loadMissionControlSessions(
  options: HistoricalSummaryFilter = {},
): HistoricalSession[] {
  const workspaceCwds = options.workspaceCwds
    ? new Set(options.workspaceCwds.filter(Boolean))
    : null;
  if (workspaceCwds?.size === 0 && !options.includePlainChats) return [];
  const isFiltered = workspaceCwds !== null || options.includePlainChats === true;
  const sessions: HistoricalSession[] = [];
  for (const dir of missionDirs()) {
    try {
      if (isFiltered) {
        const cwd = missionWorkingDirectory(readMissionState(dir));
        if (!shouldIncludeCwd(cwd, workspaceCwds, options.includePlainChats)) continue;
      }
      sessions.push(loadMissionControlSession(dir));
    } catch (error) {
      reportUnreadableMission(dir, error);
    }
  }
  return sessions.sort((a, b) => b.summary.updatedAt - a.summary.updatedAt);
}

export function missionSessionId(state: StoredMissionState, dir: string): string {
  return firstNonEmpty(state.baseSessionId) ?? basename(dir);
}

function missionTimestamps(
  dir: string,
  state: StoredMissionState,
  progress: ProgressEntry[],
): { createdAt: number; updatedAt: number } {
  const createdAt =
    dateMs(state.createdAt) || dateMs(progress[0]?.timestamp) || statSync(dir).birthtimeMs;
  const updatedAt =
    dateMs(state.updatedAt) ||
    dateMs(progress[progress.length - 1]?.timestamp) ||
    statSync(dir).mtimeMs;
  return { createdAt, updatedAt };
}

export function loadMissionControlSession(dir: string): HistoricalSession & {
  state: StoredMissionState;
  features: BridgeFeature[];
  storedProgress: StoredProgressEntry[];
} {
  const state = readMissionState(dir);
  const storedProgress = readProgress(join(dir, 'progress_log.jsonl'));
  const progress = storedProgress.map(publicProgressEntry);
  const features = readFeatures(join(dir, 'features.json'));
  const dirId = basename(dir);
  const providerSessionId = missionSessionId(state, dir);
  const firstProgressTitle = progress.find((p) => p.title)?.title;
  const cwd = missionWorkingDirectory(state);
  const title =
    firstNonEmpty(firstProgressTitle, state.missionId, lastPathSegment(cwd)) ??
    `Mission ${providerSessionId.slice(0, 8)}`;
  const { createdAt, updatedAt } = missionTimestamps(dir, state, progress);
  const modelSettings = readMissionModelSettings(dir);

  return {
    summary: {
      appSessionId: providerSessionId,
      providerSessionId,
      missionId: state.missionId ?? dirId,
      provider: DEFAULT_PROVIDER,
      sessionPurpose: 'mission-control',
      interactionMode: 'agi',
      role: 'primary',
      title,
      goal: firstNonEmpty(progress[0]?.message) ?? title,
      cwd,
      workspaceKind: cwd ? 'folder' : 'none',
      ...modelSettings,
      autonomy: modelSettings.autonomy ?? 'medium',
      phase: STATE_TO_PHASE[state.state ?? ''] ?? 'paused',
      features,
      tokensIn: 0,
      tokensOut: 0,
      contextTokens: 0,
      createdAt,
      updatedAt,
    },
    progress,
    storedProgress,
    state,
    features,
  };
}

function readMissionModelSettings(dir: string): FactoryDefaults {
  const path = join(dir, 'model-settings.json');
  if (!existsSync(path)) return {};
  const settings = objectValue(readJson(path)) ?? {};
  return {
    modelId: firstNonEmpty(stringValue(settings.model), stringValue(settings.modelId)),
    reasoningEffort: reasoningValue(settings.reasoningEffort),
    compactionModel: stringValue(settings.compactionModel),
    compactionTokenLimit: normalizeCompactionTokenLimit(settings.compactionTokenLimit),
    compactionTokenLimitPerModel: normalizeCompactionTokenLimitPerModel(
      settings.compactionTokenLimitPerModel,
    ),
    workerModelId: stringValue(settings.workerModel),
    workerReasoningEffort: reasoningValue(settings.workerReasoningEffort),
    validatorModelId: stringValue(settings.validationWorkerModel),
    validatorReasoningEffort: reasoningValue(settings.validationWorkerReasoningEffort),
    autonomy: normalizeAutonomy(settings.autonomyLevel),
  };
}

function readProgress(path: string): StoredProgressEntry[] {
  if (!existsSync(path)) return [];
  return readJsonLines<Record<string, unknown>>(path).map((entry) => {
    const handoff = objectValue(entry.handoff);
    const validation = objectValue(entry.validation);
    const entryType = stringValue(entry.type);
    return {
      type: firstNonEmpty(entryType) ?? 'entry',
      timestamp: firstNonEmpty(stringValue(entry.timestamp)) ?? new Date().toISOString(),
      title: firstNonEmpty(stringValue(entry.title), titleFromProgressType(entryType)),
      message: firstNonEmpty(
        stringValue(entry.message),
        stringValue(handoff?.salientSummary),
        stringValue(validation?.summary),
        stringValue(entry.reason),
      ),
      featureId: stringValue(entry.featureId),
      workerProviderSessionId: stringValue(entry.workerSessionId),
      spawnId: stringValue(entry.spawnId),
    };
  });
}

interface MissionProgressCorrelation {
  childrenBySpawn: Map<string, string>;
  childrenByProvider: Map<string, string>;
  correlatedSpawns: Map<string, string>;
  providerBySpawn: Map<string, string>;
  spawnByProvider: Map<string, string>;
  retiredProviders: Set<string>;
}

function recordWorkerStart(state: MissionProgressCorrelation, entry: StoredProgressEntry): void {
  const { workerProviderSessionId: providerId, spawnId } = entry;
  if (entry.type !== 'worker_started' || !providerId || !spawnId) return;
  if (state.retiredProviders.has(providerId)) return;
  const existingSpawn = state.spawnByProvider.get(providerId);
  if (existingSpawn !== undefined && existingSpawn !== spawnId) return;
  const childSessionId = state.childrenBySpawn.get(spawnId);
  if (!childSessionId) return;
  const previousProviderId = state.providerBySpawn.get(spawnId);
  if (previousProviderId && previousProviderId !== providerId) {
    state.childrenByProvider.delete(previousProviderId);
    state.retiredProviders.add(previousProviderId);
  }
  state.childrenByProvider.set(providerId, childSessionId);
  state.correlatedSpawns.set(spawnId, childSessionId);
  state.providerBySpawn.set(spawnId, providerId);
  state.spawnByProvider.set(providerId, spawnId);
}

function correlatedChildId(
  state: MissionProgressCorrelation,
  entry: StoredProgressEntry,
): string | undefined {
  const { workerProviderSessionId: providerId, spawnId } = entry;
  const byProvider =
    providerId && !state.retiredProviders.has(providerId)
      ? state.childrenByProvider.get(providerId)
      : undefined;
  const bySpawn = spawnId ? state.correlatedSpawns.get(spawnId) : undefined;
  if (providerId && spawnId) {
    const matches = state.providerBySpawn.get(spawnId) === providerId && byProvider === bySpawn;
    return matches ? byProvider : undefined;
  }
  return byProvider ?? bySpawn;
}

export function projectMissionProgress(
  entries: StoredProgressEntry[],
  children: PersistedChildSession[],
): ProgressEntry[] {
  const state: MissionProgressCorrelation = {
    childrenBySpawn: new Map(
      children.flatMap((child) =>
        child.spawnLink?.kind === 'spawn'
          ? [[child.spawnLink.id, child.childSessionId] as const]
          : [],
      ),
    ),
    childrenByProvider: new Map(),
    correlatedSpawns: new Map(),
    providerBySpawn: new Map(),
    spawnByProvider: new Map(),
    retiredProviders: new Set(),
  };
  return entries.map((entry) => {
    recordWorkerStart(state, entry);
    const childSessionId = correlatedChildId(state, entry);
    const publicEntry = publicProgressEntry(entry);
    return childSessionId ? { ...publicEntry, workerChildSessionId: childSessionId } : publicEntry;
  });
}

function publicProgressEntry(entry: StoredProgressEntry): ProgressEntry {
  const publicEntry = { ...entry };
  delete publicEntry.workerProviderSessionId;
  delete publicEntry.spawnId;
  return publicEntry;
}

function readFeatures(path: string): BridgeFeature[] {
  if (!existsSync(path)) return [];
  const file = objectValue(readJson(path));
  const rawFeatures = Array.isArray(file?.features) ? file.features : [];
  return rawFeatures.map((feature) => bridgeFeature(feature));
}

function missionDirs(): string[] {
  const root = join(homedir(), '.factory', 'missions');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .map((name) => join(root, name))
    .filter((path) => {
      try {
        return statSync(path).isDirectory() && existsSync(join(path, 'state.json'));
      } catch {
        return false;
      }
    });
}

export function resolveMissionDir(missionId: string): string {
  const unreadableDirs: string[] = [];
  for (const dir of missionDirs()) {
    if (basename(dir) === missionId) return dir;
    try {
      const state = readMissionState(dir);
      if (state.baseSessionId === missionId || state.missionId === missionId) return dir;
    } catch (error) {
      reportUnreadableMission(dir, error);
      unreadableDirs.push(dir);
    }
  }
  // An unreadable state.json hides which mission it belongs to, so name those directories.
  const skipped =
    unreadableDirs.length > 0
      ? `; unreadable mission directories: ${unreadableDirs.join(', ')}`
      : '';
  throw new Error(`Mission history not found for ${missionId}${skipped}`);
}

// Every registry rebuild re-enumerates missions, so each unreadable directory is logged once.
const reportedUnreadableMissionDirs = new Set<string>();

function reportUnreadableMission(dir: string, error: unknown): void {
  if (reportedUnreadableMissionDirs.has(dir)) return;
  reportedUnreadableMissionDirs.add(dir);
  // JSON.parse messages quote the file's contents, so name the failure instead.
  const reason = error instanceof SyntaxError ? 'a mission file is not valid JSON' : errMsg(error);
  console.warn(`Mission history ${dir} was skipped: ${reason}. Repair or remove the directory.`);
}

function titleFromProgressType(type?: string): string | undefined {
  if (!type) return undefined;
  return type.replace(/_/g, ' ');
}

function lastPathSegment(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? '';
}
