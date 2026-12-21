import { existsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import {
  botSessionMetadataValid,
  isBotStarter,
  isBotToolSet,
  isProjectToolSet,
  isRecord,
} from '@droidex/protocol';
import type {
  ContextWindowTokens,
  FactoryDefaultSettings,
  SessionSummary,
} from '@droidex/protocol';
import {
  normalizeCompactionTokenLimit,
  normalizeCompactionTokenLimitPerModel,
} from './compaction.js';
import { droidProfileForSessionPath } from './droidProfiles.js';
import {
  EXTERNAL_DROID_RECENT_WINDOW_MS,
  scanSessionFileTree,
  statSessionFile,
} from './historyDiscovery.js';
import { decodeProviderSessionIdList } from './historyProviderIds.js';
import { readJson } from './jsonFiles.js';
import { reasoningValue } from './modelCatalog.js';
import { isBotTranscriptStart } from './ownedSession.js';
import { migrateTranscriptPermissions } from './permissionSemantics.js';
import { DEFAULT_PROVIDER, providerKind } from './providers/providerKind.js';
import {
  SessionFileCache,
  type SessionFileLaunchSettings,
  type SessionFileNativeBinding,
  type SessionFileStat,
  type SessionFileSummary,
} from './sessionFileCache.js';
import { readSessionFileHead } from './sessionFileHead.js';
import type { StoredSessionStart } from './sessionTranscriptParser.js';
import {
  firstNonEmpty,
  normalizeAutonomy,
  numberValue,
  objectValue,
  stringValue,
} from './values.js';

export const SESSION_SEARCH_INDEX_FILENAME = 'session-search.sqlite';

// The tag DROIDEX puts on a Droid session a project starts as a thread. Droid
// keeps a session's tags in its settings file and copies them to its forks.
export const DROIDEX_SESSION_TAG = 'droid-control';
export const PROJECT_THREAD_TAG = 'droidex-project-thread';

interface HistorySessionFileCacheOptions {
  now?: () => number;
}

function loadOwnedProviderSessionIds(
  ownedSessions: ReturnType<DatabaseSync['prepare']>,
  ownedChildren: ReturnType<DatabaseSync['prepare']>,
): Set<string> {
  const owned = new Set<string>();
  for (const row of ownedSessions.all().filter(isRecord)) {
    const appId = stringValue(row.app_session_id);
    if (appId) owned.add(appId);
    const providerId = stringValue(row.provider_session_id);
    if (providerId) owned.add(providerId);
    for (const alias of decodeProviderSessionIdList(row.compacted_from_provider_session_ids)) {
      owned.add(alias);
    }
  }
  for (const row of ownedChildren.all().filter(isRecord)) {
    const providerId = stringValue(row.provider_session_id);
    if (providerId) owned.add(providerId);
    for (const alias of decodeProviderSessionIdList(row.previous_provider_session_ids)) {
      owned.add(alias);
    }
  }
  return owned;
}

export function sessionTitle(start: StoredSessionStart, providerSessionId: string): string {
  return (
    firstNonEmpty(start.sessionTitle, start.title) ?? `Session ${providerSessionId.slice(0, 8)}`
  );
}

export function contextWindowTokensValue(value: unknown): ContextWindowTokens | undefined {
  if (value === 200000 || value === 1000000) return value;
  return undefined;
}

// Stored as 0 or 1 in SQLite and as a boolean in a transcript head line.
export function fastModeValue(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 0 || value === 1) return value === 1;
  return undefined;
}

export function createHistorySessionFileCache(
  db: DatabaseSync,
  canonicalDb: DatabaseSync,
  options: HistorySessionFileCacheOptions = {},
): SessionFileCache {
  const ownedChat = canonicalDb.prepare(`
    SELECT * FROM app_sessions WHERE provider_session_id = ?
  `);
  const ownedSessions = canonicalDb.prepare(`
    SELECT app_session_id, provider_session_id, compacted_from_provider_session_ids
    FROM app_sessions
  `);
  const ownedChildren = canonicalDb.prepare(`
    SELECT provider_session_id, previous_provider_session_ids
    FROM child_sessions
  `);
  const now = options.now ?? Date.now;
  return new SessionFileCache(
    db,
    () =>
      scanSessionFileTree({
        ownedProviderSessionIds: loadOwnedProviderSessionIds(ownedSessions, ownedChildren),
        recentCutoffMs: now() - EXTERNAL_DROID_RECENT_WINDOW_MS,
      }),
    summarizeSessionFile,
    statSessionFile,
    (summary) => {
      if (summary.role !== 'primary' || summary.sessionPurpose !== 'chat') return false;
      const row = ownedChat.get(summary.providerSessionId ?? summary.appSessionId);
      return (
        row?.session_purpose === 'chat' &&
        stringValue(row.title) !== undefined &&
        numberValue(row.updated_at) !== undefined
      );
    },
  );
}

function optionalSessionSummaryFields(
  start: StoredSessionStart,
  filePath: string,
  provider: SessionSummary['provider'],
  sidecarSettings: Record<string, unknown>,
  isProjectThread: boolean,
): Partial<SessionSummary> {
  const droidProfile = droidProfileForSessionPath(filePath);
  return {
    ...(droidProfile ? { droidProfile } : {}),
    ...(start.resumeId ? { resumeId: start.resumeId } : {}),
    // A Codex thread stored without the record started before Canvas existed,
    // and one stored as 'at_start' started with the toolkit before v2, whose
    // tools DROIDEX no longer answers: neither can design.
    ...(provider === 'codex' ? { canvasTools: start.canvasTools === 'v2' ? 'v2' : 'none' } : {}),
    ...(isProjectToolSet(start.projectTools) ? { projectTools: start.projectTools } : {}),
    ...(hasSessionTag(sidecarSettings, PROJECT_THREAD_TAG) || isProjectThread
      ? { projectThread: true }
      : {}),
  };
}

// Builds the base summary and launch settings for one on-disk session file
// from a single bounded head read. The summary is null when the file is not
// admitted to durable top-level history. The app_sessions patch overlay is
// applied by the caller.
function summarizeSessionFile(
  providerSessionId: string,
  file: SessionFileStat,
): SessionFileSummary {
  const { start, hasPrompt, hasCompletedConversation, isProjectThread } = readSessionFileHead(
    file.path,
    file.sizeBytes,
  );
  const sidecarSettings = readAdjacentSessionSettings(file.path);
  const settings = readSessionModelSettings(start, file.path, sidecarSettings);
  // Resuming a session needs its model even when the session never earns a
  // sidebar row, so launch settings are cached independently of admission.
  const launch = launchSettings(settings);
  const cachedLaunch = launch ? { launchSettings: launch } : {};
  if (!start) return { summary: null, ...cachedLaunch };
  // A Droid file carries no binding, so it reads as Droid without migration.
  const provider = providerKind(start.provider) ?? DEFAULT_PROVIDER;
  const botOwned = isBotTranscriptStart(start);
  const resumeId = stringValue(start.resumeId);
  const droidProfile = provider === 'droid' ? droidProfileForSessionPath(file.path) : undefined;
  const nativeBinding: SessionFileNativeBinding | undefined =
    botOwned || resumeId
      ? {
          provider,
          ...(resumeId ? { resumeId } : {}),
          ...(droidProfile ? { droidProfile } : {}),
          ...(botOwned ? { botOwned: true as const } : {}),
        }
      : undefined;
  const cachedMeta = {
    ...cachedLaunch,
    ...(nativeBinding ? { nativeBinding } : {}),
  };
  const classification = classifyStoredSession(start);
  const bot = botOwnership(start);
  // App-owned transcripts persist the prompt and provider binding before a reply.
  const isDurable = hasCompletedConversation || (provider !== DEFAULT_PROVIDER && hasPrompt);
  if (!classification || !bot || !isDurable) return { summary: null, ...cachedMeta };
  const title = sessionTitle(start, providerSessionId);
  return {
    summary: {
      appSessionId: providerSessionId,
      providerSessionId,
      missionId: classification.missionId,
      provider,
      ...optionalSessionSummaryFields(
        start,
        file.path,
        provider,
        sidecarSettings,
        Boolean(isProjectThread),
      ),
      sessionPurpose: classification.sessionPurpose,
      ...bot,
      interactionMode: classification.interactionMode,
      role: classification.role,
      title,
      goal: title,
      cwd: start.cwd ?? '',
      workspaceKind: start.cwd ? 'folder' : 'none',
      ...settings,
      autonomy: settings.autonomy ?? 'low',
      phase: 'paused',
      streaming: false,
      queuedSends: 0,
      features: [],
      tokensIn: 0,
      tokensOut: 0,
      contextTokens: 0,
      createdAt: file.birthtimeMs,
      updatedAt: file.mtimeMs,
    },
    ...cachedMeta,
  };
}

function launchSettings(settings: FactoryDefaultSettings): SessionFileLaunchSettings | undefined {
  if (!settings.modelId) return undefined;
  return {
    modelId: settings.modelId,
    ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
  };
}

// A Bot session file names its role. One whose record does not add up, read
// as written, is not listed, so it can never be resumed as a plain chat.
function botOwnership(
  start: StoredSessionStart,
): Partial<Pick<SessionSummary, 'sessionPurpose' | 'startedBy' | 'botTools'>> | null {
  const { botTools, startedBy } = start;
  const sessionPurpose: SessionSummary['sessionPurpose'] =
    start.sessionPurpose === 'bot' ? 'bot' : 'chat';
  if (sessionPurpose === 'chat' && botTools === undefined && startedBy === undefined) return {};
  if (startedBy !== undefined && !isBotStarter(startedBy)) return null;
  if (botTools !== undefined && !isBotToolSet(botTools)) return null;
  const ownership = {
    sessionPurpose,
    ...(startedBy ? { startedBy } : {}),
    ...(botTools ? { botTools } : {}),
  };
  return botSessionMetadataValid(ownership) ? ownership : null;
}

function classifyStoredSession(
  start: StoredSessionStart,
): Pick<SessionSummary, 'sessionPurpose' | 'interactionMode' | 'role' | 'missionId'> | null {
  if (start.decompSessionType === 'worker') return null;
  if (start.decompSessionType === 'validator') return null;
  // Factory Task-tool children are never standalone conversations.
  if (start.callingSessionId || start.callingToolUseId) return null;
  const mode = sessionInteractionMode(start);
  const missionControlId = start.decompMissionId;
  if (start.decompSessionType === 'orchestrator' || missionControlId) {
    return {
      sessionPurpose: 'mission-control',
      interactionMode: 'agi',
      role: 'primary',
      missionId: missionControlId,
    };
  }
  if (mode === 'spec') {
    return {
      sessionPurpose: 'chat',
      interactionMode: 'spec',
      role: 'primary',
      missionId: undefined,
    };
  }
  return {
    sessionPurpose: 'chat',
    interactionMode: mode === 'agi' ? 'agi' : 'auto',
    role: 'primary',
    missionId: undefined,
  };
}

export function hasSessionTag(sidecarSettings: Record<string, unknown>, name: string): boolean {
  const { tags } = sidecarSettings;
  return Array.isArray(tags) && tags.some((tag) => objectValue(tag)?.name === name);
}

function sessionInteractionMode(start: StoredSessionStart): string | undefined {
  const direct = objectValue(start)?.interactionMode;
  const settings = objectValue(objectValue(start)?.settings);
  return stringValue(direct) ?? stringValue(settings?.interactionMode);
}

function resolveModelAndReasoning(
  sidecarSettings: Record<string, unknown>,
  settings: Record<string, unknown>,
  raw: Record<string, unknown>,
): Pick<FactoryDefaultSettings, 'modelId' | 'reasoningEffort'> {
  // Once the sidecar names the model the head line is history, including when
  // it names none: that is the record of a chat reset to its provider's own
  // default, not an absent setting to fall back from.
  const modelId = Object.hasOwn(sidecarSettings, 'modelId')
    ? stringValue(sidecarSettings.modelId)
    : firstNonEmpty(
        stringValue(sidecarSettings.model),
        stringValue(settings.modelId),
        stringValue(settings.model),
        stringValue(raw.modelId),
        stringValue(raw.model),
      );
  const rawReasoning = Object.hasOwn(sidecarSettings, 'reasoningEffort')
    ? stringValue(sidecarSettings.reasoningEffort)
    : firstNonEmpty(stringValue(settings.reasoningEffort), stringValue(raw.reasoningEffort));
  return {
    modelId,
    reasoningEffort: reasoningValue(rawReasoning),
  };
}

function readSessionModelSettings(
  start: StoredSessionStart | undefined,
  sessionPath: string,
  sidecarSettings: Record<string, unknown>,
): FactoryDefaultSettings & Pick<SessionSummary, 'fastMode' | 'contextWindowTokens'> {
  const raw = objectValue(start) ?? {};
  const settings = objectValue(raw.settings) ?? objectValue(raw.sessionSettings) ?? {};
  return {
    fastMode: fastModeValue(
      sidecarSettings.fastMode !== undefined ? sidecarSettings.fastMode : raw.fastMode,
    ),
    ...resolveModelAndReasoning(sidecarSettings, settings, raw),
    contextWindowTokens: contextWindowTokensValue(
      sidecarSettings.contextWindowTokens !== undefined
        ? sidecarSettings.contextWindowTokens
        : raw.contextWindowTokens,
    ),
    compactionModel: firstNonEmpty(
      stringValue(sidecarSettings.compactionModel),
      stringValue(settings.compactionModel),
      stringValue(raw.compactionModel),
    ),
    compactionTokenLimit:
      normalizeCompactionTokenLimit(sidecarSettings.compactionTokenLimit) ??
      normalizeCompactionTokenLimit(settings.compactionTokenLimit) ??
      normalizeCompactionTokenLimit(raw.compactionTokenLimit),
    compactionTokenLimitPerModel:
      normalizeCompactionTokenLimitPerModel(sidecarSettings.compactionTokenLimitPerModel) ??
      normalizeCompactionTokenLimitPerModel(settings.compactionTokenLimitPerModel) ??
      normalizeCompactionTokenLimitPerModel(raw.compactionTokenLimitPerModel),
    autonomy: migrateTranscriptPermissions(
      sessionPath,
      providerKind(start?.provider) ?? DEFAULT_PROVIDER,
      normalizeAutonomy(
        stringValue(sidecarSettings.autonomyLevel) ??
          stringValue(settings.autonomyLevel) ??
          stringValue(raw.autonomyLevel),
      ),
      raw.permissionSemanticsRevision,
    ),
  };
}

export function readAdjacentSessionSettings(sessionPath: string): Record<string, unknown> {
  const settingsPath = sessionPath.replace(/\.jsonl$/, '.settings.json');
  if (!existsSync(settingsPath)) return {};
  try {
    return objectValue(readJson(settingsPath)) ?? {};
  } catch {
    return {};
  }
}
