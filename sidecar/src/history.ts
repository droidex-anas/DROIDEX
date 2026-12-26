import { existsSync, mkdirSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  firstNonEmpty,
  normalizeAutonomy,
  numberValue,
  objectValue,
  stringValue,
  uniqueStrings,
} from './values.js';
import { reasoningValue } from './modelCatalog.js';
import {
  DROID_PROFILES,
  PROJECT_TOOL_SETS,
  SESSION_PURPOSES,
  botSessionMetadataValid,
  isBotStarter,
  isBotToolSet,
  isRecord,
} from '@droidex/protocol';
import type {
  SessionRole,
  FactoryDefaultSettings,
  SessionHistoryEntry,
  SessionSummary,
  ProgressEntry,
  ReasoningEffort,
  TranscriptEvent,
  TranscriptTurnOutline,
  TranscriptTurnRange,
} from '@droidex/protocol';
import {
  normalizeCompactionTokenLimit,
  normalizeCompactionTokenLimitPerModel,
} from './compaction.js';
import type {
  SessionFileNativeBinding,
  SessionFileReconciliation,
  SessionFileSnapshot,
} from './sessionFileCache.js';
import { SessionFileMirror } from './sessionFileMirror.js';
import { readSessionRawWindow } from './sessionTranscript.js';
import type { StoredMessageLine } from './sessionTranscriptParser.js';
import { decodeProviderSessionIdList } from './historyProviderIds.js';
import { persistedChildSessionFromRow } from './persistedChildSessionRowDecoder.js';
import {
  missionSessionId,
  projectMissionProgress,
  readMissionProgress,
  readMissionState,
  resolveMissionDir,
} from './historyMissions.js';
import { shouldIncludeCwd, type HistoricalSummaryFilter } from './historySummaryFilter.js';
import { parseJsonLines, readJson } from './jsonFiles.js';
import {
  assertCanonicalHistorySchema,
  ensureCanonicalHistorySchema,
  historySchemaRecovery,
} from './historySchema.js';
import { isBotTranscriptStart } from './ownedSession.js';
import { migrateHistoryPermissions } from './permissionSemantics.js';
import { readSessionStart } from './sessionFileHead.js';
import { droidexHistoryDir } from './droidexPaths.js';
import { SESSION_SETTINGS } from './historyWriteStatements.js';
import {
  HistoryTranscriptWindow,
  type TranscriptWindow,
  type TranscriptWindowOptions,
} from './historyTranscriptWindow.js';
import {
  DROIDEX_SESSION_TAG,
  contextWindowTokensValue,
  fastModeValue,
  hasSessionTag,
  readAdjacentSessionSettings,
  sessionTitle,
} from './historySessionFileCache.js';

export {
  DROIDEX_SESSION_TAG,
  createHistorySessionFileCache,
  SESSION_SEARCH_INDEX_FILENAME,
} from './historySessionFileCache.js';

const SUMMARY_ROWS_SQL = `
  SELECT app_sessions.*, p.value_json AS droid_profile_json, t.value_json AS project_tools_json,
         COALESCE(s.value_json, o.value_json) AS started_by, w.value_json AS report_wakes, b.value_json AS bot_tools,
         u.value_json AS ultracode
  FROM app_sessions
  LEFT JOIN settings p ON p.scope = ? || app_sessions.app_session_id
  LEFT JOIN settings t ON t.scope = ? || app_sessions.app_session_id
  LEFT JOIN settings s ON s.scope = ? || app_sessions.app_session_id
  LEFT JOIN settings o ON o.scope = ? || app_sessions.app_session_id
  LEFT JOIN settings w ON w.scope = ? || app_sessions.app_session_id
  LEFT JOIN settings b ON b.scope = ? || app_sessions.app_session_id
  LEFT JOIN settings u ON u.scope = ? || app_sessions.app_session_id
`;
const SESSION_SETTING_SCOPES = Object.values(SESSION_SETTINGS);

export interface HistoricalSession {
  summary: SessionSummary;
  progress: ProgressEntry[];
}

interface SummaryPatchesAndHidden {
  patches: Map<string, Partial<SessionSummary>>;
  hiddenProviderSessionIds: Set<string>;
}

export interface HydratedSessionHistory {
  progress: ProgressEntry[];
  transcripts: TranscriptEvent[];
  // Opaque cursor for the next (older) page of orchestrator scrollback across
  // the compaction chain; undefined once the oldest segment has been loaded.
  olderCursor?: string;
}

export type FactoryDefaults = FactoryDefaultSettings;

type PersistedChildRole = 'worker' | 'validator';
type PersistedChildStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed';

export interface PersistedChildSpawnLink {
  kind: 'tool-use' | 'spawn';
  id: string;
}

export interface PersistedChildSession {
  parentAppSessionId: string;
  childSessionId: string;
  providerSessionId?: string;
  previousProviderSessionIds?: string[];
  role: PersistedChildRole;
  label?: string;
  prompt?: string;
  group?: string;
  phase?: string;
  status: PersistedChildStatus;
  modelId: string;
  reasoningEffort?: ReasoningEffort;
  spawnLink?: PersistedChildSpawnLink;
  transcriptAvailable: boolean;
  startedAt?: number;
  settledAt?: number;
  updatedAt: number;
}

export const SESSION_INDEX_FILENAME = 'session-index.sqlite';

function rowsOf(rows: unknown[]): Record<string, unknown>[] {
  return rows.filter(isRecord);
}

function rowOf(row: unknown): Record<string, unknown> | undefined {
  return isRecord(row) ? row : undefined;
}

export function loadSessionHistory(): SessionHistoryEntry[] {
  const rows: SessionHistoryEntry[] = [];
  for (const [providerSessionId, path] of sessionPathIndex()) {
    const stat = statSync(path);
    const start = readSessionStart(path, stat.size);
    if (isBotTranscriptStart(start)) continue;
    rows.push({
      providerSessionId,
      title: sessionTitle(start, providerSessionId),
      cwd: start.cwd,
      modifiedTime: stat.mtimeMs,
      createdTime: stat.birthtimeMs,
      messageCount: countSessionMessages(path),
    });
  }
  return rows.sort((a, b) => b.modifiedTime - a.modifiedTime);
}

export function sessionFilePath(providerSessionId: string): string | undefined {
  return sessionPathIndex().get(providerSessionId);
}

/**
 * Whether an indexed transcript file's head line carries any Bot mark, even
 * when the file has no admitted display summary.
 */
export function isBotTranscriptFile(providerSessionId: string): boolean {
  const path = sessionFilePath(providerSessionId);
  if (!path) return false;
  try {
    return isBotTranscriptStart(readSessionStart(path, statSync(path).size));
  } catch {
    return false;
  }
}

export function wasStartedByDroidex(providerSessionId: string): boolean {
  const path = sessionFilePath(providerSessionId);
  return (
    path !== undefined && hasSessionTag(readAdjacentSessionSettings(path), DROIDEX_SESSION_TAG)
  );
}

export function sessionOrganizationId(providerSessionId: string): string | undefined {
  const path = sessionPathIndex().get(providerSessionId);
  if (!path) return undefined;
  try {
    return readSessionStart(path, statSync(path).size).organizationId;
  } catch {
    // The file can be removed between the index update and this read.
    return undefined;
  }
}

// The module-level chain readers share the live index's connection instead of
// opening the same database per transcript load. Reads stay autocommit, so
// each query observes the latest committed writes exactly as a fresh open.
const sharedHistoryConnections = new Set<{ path: string; db: DatabaseSync }>();

export class HistoryIndex {
  private db: DatabaseSync;
  private readonly sharedConnection: { path: string; db: DatabaseSync };
  private readonly sessionFiles = new SessionFileMirror();

  constructor() {
    const dir = droidexHistoryDir();
    mkdirSync(dir, { recursive: true });
    const path = join(dir, SESSION_INDEX_FILENAME);
    const db = new DatabaseSync(path);
    try {
      HistoryIndex.initializeOrValidateHistorySchema(db);
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec('PRAGMA temp_store = MEMORY');
      db.exec('PRAGMA cache_size = -16000');
      db.exec('PRAGMA mmap_size = 67108864');
      this.db = db;
      sessionIndexMemo ??= this.sessionFiles.pathIndex();
    } catch (error) {
      db.close();
      throw error;
    }
    this.sharedConnection = { path, db };
    sharedHistoryConnections.add(this.sharedConnection);
  }

  get sessionFileCacheSize(): number {
    return this.sessionFiles.size;
  }

  sessionLaunchSettings(
    providerSessionId: string,
  ): Pick<FactoryDefaults, 'modelId' | 'reasoningEffort'> | undefined {
    return this.sessionFiles.sessionLaunchSettings(providerSessionId);
  }

  sessionNativeBindings(): Map<string, SessionFileNativeBinding> {
    return this.sessionFiles.nativeBindings();
  }

  listHistoricalSessions(options: HistoricalSummaryFilter = {}): HistoricalSession[] {
    const workspaceCwds = options.workspaceCwds
      ? new Set(options.workspaceCwds.filter(Boolean))
      : null;
    if (workspaceCwds?.size === 0 && !options.includePlainChats) return [];
    const patches = this.summaryPatches();
    const rows: HistoricalSession[] = [];
    for (const cached of this.sessionFiles.summaries()) {
      const summary = applyCachedSummary(cached, patches);
      if (
        (workspaceCwds || options.includePlainChats) &&
        !shouldIncludeCwd(summary.cwd, workspaceCwds, options.includePlainChats)
      )
        continue;
      rows.push({ summary, progress: [] });
    }
    return rows.sort((a, b) => b.summary.updatedAt - a.summary.updatedAt);
  }

  changedChats(result: SessionFileReconciliation): number {
    return this.sessionFiles.changedChats(result);
  }

  applySessionFileReconciliation(result: SessionFileReconciliation): boolean {
    if (!this.sessionFiles.applyReconciliation(result)) return false;
    updateSessionIndex(result, this.sessionFiles);
    return true;
  }

  replaceSessionFileSnapshot(snapshot: SessionFileSnapshot): boolean {
    const changed = this.sessionFiles.replaceSnapshot(snapshot);
    sessionIndexMemo = this.sessionFiles.pathIndex();
    return changed;
  }

  static initializeOrValidateHistorySchema(db: DatabaseSync): void {
    ensureCanonicalHistorySchema(db);
    migrateHistoryPermissions(db);
  }

  summaryPatchesAndHidden(): SummaryPatchesAndHidden {
    const rows = rowsOf(this.db.prepare(SUMMARY_ROWS_SQL).all(...SESSION_SETTING_SCOPES));
    const patches = summaryPatchesFromRows(rows);
    applyStoredCompactionGenerations(this.db, patches);
    return { patches, hiddenProviderSessionIds: hiddenProviderSessionIdsFromRows(rows) };
  }

  appSessionIds(): string[] {
    const rows = rowsOf(
      this.db.prepare('SELECT app_session_id FROM app_sessions ORDER BY app_session_id').all(),
    );
    return rows.map((row) => {
      const id = stringValue(row.app_session_id);
      if (!id) throw new Error('Canonical history contains an invalid app session ID.');
      return id;
    });
  }

  private summaryPatches(): Map<string, Partial<SessionSummary>> {
    return this.summaryPatchesAndHidden().patches;
  }

  childProviderSessionIds(): Set<string> {
    const ids = new Set<string>();
    const rows = rowsOf(
      this.db
        .prepare('SELECT provider_session_id, previous_provider_session_ids FROM child_sessions')
        .all(),
    );
    for (const row of rows) {
      const providerId = stringValue(row.provider_session_id);
      if (providerId) ids.add(providerId);
      for (const alias of decodeProviderSessionIdList(row.previous_provider_session_ids)) {
        ids.add(alias);
      }
    }
    return ids;
  }

  childSessions(parentAppSessionId: string): PersistedChildSession[] {
    return readChildSessionRows(this.db, parentAppSessionId);
  }

  childSession(
    parentAppSessionId: string,
    childSessionId: string,
  ): PersistedChildSession | undefined {
    const row = rowOf(
      this.db
        .prepare(
          'SELECT * FROM child_sessions WHERE parent_app_session_id = ? AND child_session_id = ?',
        )
        .get(parentAppSessionId, childSessionId),
    );
    return row ? persistedChildSessionFromRow(row) : undefined;
  }

  close(): void {
    sharedHistoryConnections.delete(this.sharedConnection);
    this.db.close();
  }
}

// Reads through the live index connection when one holds this database open —
// its schema was validated and migrated at open and cannot change under the
// single-writer lease — and otherwise opens, asserts, and closes a throwaway
// connection as every chain read did before sharing.
function readCanonicalHistory<T>(empty: T, read: (db: DatabaseSync) => T): T {
  const path = join(droidexHistoryDir(), SESSION_INDEX_FILENAME);
  for (const connection of sharedHistoryConnections) {
    if (connection.path === path) return read(connection.db);
  }
  if (!existsSync(path)) return empty;
  const db = new DatabaseSync(path);
  try {
    assertCanonicalHistorySchema(db);
    return read(db);
  } finally {
    db.close();
  }
}

// Only the rows one lookup key can name: both identity columns key every row
// and rowid order reproduces the full scan's last-wins overwrite, so the
// decode is row for row what the full-table read resolved to.
function storedChainPatchRows(db: DatabaseSync, key: string): Map<string, Partial<SessionSummary>> {
  const rows = rowsOf(
    db
      .prepare(
        `${SUMMARY_ROWS_SQL}
       WHERE app_sessions.app_session_id = ? OR app_sessions.provider_session_id = ?
       ORDER BY app_sessions.rowid`,
      )
      .all(...SESSION_SETTING_SCOPES, key, key),
  );
  return summaryPatchesFromRows(rows);
}

function storedChainPatch(
  db: DatabaseSync,
  appSessionId: string,
  providerSessionId: string,
): Partial<SessionSummary> | undefined {
  const byAppSessionId = storedChainPatchRows(db, appSessionId).get(appSessionId);
  if (byAppSessionId || providerSessionId === appSessionId) return byAppSessionId;
  return storedChainPatchRows(db, providerSessionId).get(providerSessionId);
}

function readChildSessionRows(
  db: DatabaseSync,
  parentAppSessionId: string,
): PersistedChildSession[] {
  const rows = rowsOf(
    db
      .prepare(
        'SELECT * FROM child_sessions WHERE parent_app_session_id = ? ORDER BY updated_at ASC, child_session_id ASC',
      )
      .all(parentAppSessionId),
  );
  return rows.map(persistedChildSessionFromRow);
}

function applyStoredCompactionGenerations(
  db: DatabaseSync,
  patches: Map<string, Partial<SessionSummary>>,
): void {
  const rows = rowsOf(
    db
      .prepare(
        `SELECT app_session_id,
              SUM(CASE WHEN id LIKE 'compaction-%' THEN 1 ELSE 0 END) AS live_count,
              SUM(CASE WHEN id NOT LIKE 'compaction-%' THEN 1 ELSE 0 END) AS history_count
       FROM events
       WHERE kind = 'compaction'
         AND app_session_id IS NOT NULL
         AND (source_session_id = app_session_id OR source_session_id = 'primary')
       GROUP BY app_session_id`,
      )
      .all(),
  );
  for (const row of rows) {
    const appSessionId = stringValue(row.app_session_id);
    const liveCount = numberValue(row.live_count) ?? 0;
    const historyCount = numberValue(row.history_count) ?? 0;
    const patch = appSessionId ? patches.get(appSessionId) : undefined;
    if (!patch) continue;
    patch.autoCompactions = Math.max(patch.autoCompactions ?? 0, liveCount, historyCount);
  }
}

function summaryPatchesFromRows(
  rows: Record<string, unknown>[],
): Map<string, Partial<SessionSummary>> {
  const patches = new Map<string, Partial<SessionSummary>>();
  for (const row of rows) {
    const appSessionId = stringValue(row.app_session_id);
    const providerSessionId = stringValue(row.provider_session_id);
    if (!appSessionId || !providerSessionId) continue;
    const patch: Partial<SessionSummary> = {
      appSessionId,
      providerSessionId,
      ...storedDroidProfile(row.droid_profile_json),
      projectTools: PROJECT_TOOL_SETS.find((set) => JSON.stringify(set) === row.project_tools_json),
      ...storedBotOwnership(row),
      ...storedReportWakes(row.report_wakes),
      ...(row.ultracode === null ? {} : { ultracode: row.ultracode === 'true' }),
      compactedFromProviderSessionIds: decodeProviderSessionIdList(
        row.compacted_from_provider_session_ids,
        historySchemaRecovery(),
      ),
      interactionMode: sessionInteractionModeValue(stringValue(row.interaction_mode)),
      title: nonEmptyStringValue(row.title),
      cwd: stringValue(row.cwd),
      workspaceKind: workspaceKind(stringValue(row.workspace_kind)),
      modelId: stringValue(row.model_id),
      reasoningEffort: reasoningValue(row.reasoning_effort),
      fastMode: fastModeValue(row.fast_mode),
      contextWindowTokens: contextWindowTokensValue(row.context_window_tokens),
      compactionModel: stringValue(row.compaction_model),
      workerModelId: stringValue(row.worker_model_id),
      workerReasoningEffort: reasoningValue(row.worker_reasoning_effort),
      validatorModelId: stringValue(row.validator_model_id),
      validatorReasoningEffort: reasoningValue(row.validator_reasoning_effort),
      autonomy: normalizeAutonomy(row.autonomy),
      tokensIn: numberValue(row.tokens_in),
      tokensOut: numberValue(row.tokens_out),
      contextTokens: numberValue(row.context_tokens),
      contextRemainingTokens: numberValue(row.context_remaining_tokens),
      contextAccuracy: contextAccuracy(row.context_accuracy),
      contextUpdatedAt: stringValue(row.context_updated_at),
      maxContextTokens: numberValue(row.max_context_tokens),
      autoCompactions: numberValue(row.auto_compactions),
      updatedAt: numberValue(row.updated_at),
    };
    patches.set(appSessionId, patch);
    patches.set(providerSessionId, patch);
  }
  return patches;
}

function storedReportWakes(value: unknown): Pick<SessionSummary, 'reportWakes'> {
  if (value === null) return {};
  const wakes = Number(value);
  if (!Number.isInteger(wakes) || wakes < 0)
    throw new Error('Stored report wakes are invalid. Restore the history database.');
  return { reportWakes: wakes };
}

// A Bot session restored without its whole ownership record could be resumed
// as a plain chat, so an incomplete one is refused like any corrupt binding.
function storedBotOwnership(
  row: Record<string, unknown>,
): Partial<Pick<SessionSummary, 'startedBy' | 'sessionPurpose' | 'botTools'>> {
  const ownership = {
    ...storedStarter(row.started_by),
    sessionPurpose: sessionPurpose(stringValue(row.session_purpose)),
    ...storedBotTools(row.bot_tools),
  };
  if (!botSessionMetadataValid(ownership))
    throw new Error('Stored Bot session ownership is invalid. Restore the history database.');
  return ownership;
}

function storedBotTools(value: unknown): Pick<SessionSummary, 'botTools'> {
  if (value === null || value === undefined) return {};
  const botTools = typeof value === 'string' ? value.slice(1, -1) : undefined;
  if (!isBotToolSet(botTools) || value !== JSON.stringify(botTools))
    throw new Error('Stored Bot tools are invalid. Restore the history database.');
  return { botTools };
}

function storedStarter(value: unknown): Pick<SessionSummary, 'startedBy'> {
  if (value === null || value === undefined) return {};
  const starter: unknown = typeof value === 'string' ? JSON.parse(value) : undefined;
  if (starter && typeof starter === 'object' && 'by' in starter) {
    if (
      starter.by === 'chat' &&
      'appSessionId' in starter &&
      typeof starter.appSessionId === 'string' &&
      'reportBack' in starter &&
      typeof starter.reportBack === 'boolean' &&
      (!('coPiloted' in starter) || starter.coPiloted === true)
    )
      return {
        startedBy: {
          by: 'chat',
          appSessionId: starter.appSessionId,
          reportBack: starter.reportBack,
          ...('coPiloted' in starter ? { coPiloted: true } : {}),
        },
      };
    if (starter.by === 'outside' && 'clientId' in starter && typeof starter.clientId === 'string')
      return { startedBy: { by: 'outside', clientId: starter.clientId } };
    if (isBotStarter(starter))
      return {
        startedBy: { by: 'bot', botId: starter.botId, commitmentId: starter.commitmentId },
      };
  }
  throw new Error('Stored chat starter is invalid. Restore the history database.');
}

function storedDroidProfile(value: unknown): Pick<SessionSummary, 'droidProfile'> {
  if (value === null || value === undefined) return { droidProfile: undefined };
  const droidProfile = DROID_PROFILES.find((profile) => JSON.stringify(profile) === value);
  if (!droidProfile)
    throw new Error('Stored Droid profile binding is invalid. Restore the history database.');
  return { droidProfile };
}

function hiddenProviderSessionIdsFromRows(rows: Record<string, unknown>[]): Set<string> {
  const hidden = new Set<string>();
  for (const row of rows) {
    const appSessionId = stringValue(row.app_session_id);
    for (const providerSessionId of decodeProviderSessionIdList(
      row.compacted_from_provider_session_ids,
      historySchemaRecovery(),
    )) {
      if (providerSessionId && providerSessionId !== appSessionId) hidden.add(providerSessionId);
    }
  }
  return hidden;
}

export function applyCachedSummary(
  summary: SessionSummary,
  cached: Map<string, Partial<SessionSummary>>,
): SessionSummary {
  const patch =
    cached.get(summary.providerSessionId ?? summary.appSessionId) ??
    cached.get(summary.appSessionId);
  if (!patch) return withoutUltraLevel(summary);
  const defined = definedPatch(patch);
  const merged: SessionSummary = {
    ...summary,
    ...defined,
    updatedAt: Math.max(summary.updatedAt, defined.updatedAt ?? 0),
    appSessionId: defined.appSessionId ?? summary.appSessionId,
    providerSessionId: defined.providerSessionId ?? summary.providerSessionId,
    missionId: defined.missionId ?? summary.missionId,
    sessionPurpose: defined.sessionPurpose ?? summary.sessionPurpose,
    interactionMode: defined.interactionMode ?? summary.interactionMode,
    role: defined.role ?? summary.role,
  };
  if ('droidProfile' in patch && patch.droidProfile === undefined) delete merged.droidProfile;
  return withoutUltraLevel(merged);
}

// Claude Code chats saved Ultracode as a level of its own, `ultra`, which ran
// xhigh. Codex still has a level by that name. Remove this when upgrades from
// 1.7.18 and earlier are no longer supported.
function withoutUltraLevel(summary: SessionSummary): SessionSummary {
  if (summary.provider !== 'claude' || summary.reasoningEffort !== 'ultra') return summary;
  return { ...summary, reasoningEffort: 'xhigh', ultracode: summary.ultracode ?? true };
}

function nonEmptyStringValue(value: unknown): string | undefined {
  const text = stringValue(value);
  return text && text.length > 0 ? text : undefined;
}

function definedPatch(patch: Partial<SessionSummary>): Partial<SessionSummary> {
  return Object.fromEntries(
    Object.entries<unknown>(patch).filter(([, value]) => value !== undefined),
  );
}

export async function hydrateHistoricalSession(
  missionId: string,
  opts: { cursor?: string; limit?: number } = {},
): Promise<HydratedSessionHistory> {
  const dir = resolveMissionDir(missionId);
  const state = readMissionState(dir);
  const appSessionId = missionSessionId(state, dir);

  // The orchestrator backing session is rekeyed on every compaction, so the
  // full conversation is spread across a CHAIN of session files. Resolve that
  // chain (oldest -> newest) from the persisted app-session row; replaying only
  // the latest segment is what made compacted chats lose their scrollback.
  const chain = resolveSessionChain(appSessionId, appSessionId);
  const window = await loadSessionTranscriptWindow(appSessionId, chain, opts);

  // Older pages only extend the orchestrator scrollback; progress was already delivered with the newest page.
  if (opts.cursor) {
    return { progress: [], transcripts: window.events, olderCursor: window.olderCursor };
  }

  const children = readCanonicalHistory([], (db) => readChildSessionRows(db, appSessionId));
  const progress = projectMissionProgress(readMissionProgress(dir), children);
  if (window.olderCursor) {
    try {
      const outlined = await attachSessionTurnOutline(
        appSessionId,
        chain,
        window.events,
        window.olderCursor,
        'primary',
      );
      return {
        progress,
        transcripts: outlined.events,
        olderCursor: outlined.olderCursor,
        ...(outlined.turnOutline ? { turnOutline: outlined.turnOutline } : {}),
      };
    } catch (error) {
      console.error('Failed to attach history turn outline:', error);
    }
  }
  return { progress, transcripts: window.events, olderCursor: window.olderCursor };
}

// The provider session ids (oldest -> newest) the persisted app-session row
// names, whether or not their session files still exist.
export function storedProviderSessionIds(
  appSessionId: string,
  providerSessionId: string,
): string[] {
  const patch = readCanonicalHistory(undefined, (db) =>
    storedChainPatch(db, appSessionId, providerSessionId),
  );
  const currentSession = patch?.providerSessionId ?? providerSessionId;
  const compactedFrom = patch?.compactedFromProviderSessionIds ?? [];
  return uniqueStrings([...compactedFrom, currentSession]);
}

// The compaction chain, filtered to session files that still exist.
export function resolveSessionChain(appSessionId: string, providerSessionId: string): string[] {
  const sessionFiles = sessionPathIndex();
  const providerIds = storedProviderSessionIds(appSessionId, providerSessionId);
  return uniqueStrings([appSessionId, ...providerIds]).filter((id) => sessionFiles.has(id));
}

const transcriptWindow = new HistoryTranscriptWindow();

export function invalidateSessionTranscripts(): void {
  transcriptWindow.invalidate();
}

export function loadSessionTranscriptWindow(
  appSessionId: string,
  chainProviderSessionIds: string[],
  opts: TranscriptWindowOptions = {},
): Promise<TranscriptWindow> {
  return transcriptWindow.loadWindow(
    sessionPathIndex(),
    appSessionId,
    chainProviderSessionIds,
    opts,
  );
}

export function attachSessionTurnOutline(
  appSessionId: string,
  chainProviderSessionIds: string[],
  initialEvents: TranscriptEvent[],
  initialOlderCursor: string,
  role: SessionRole = 'primary',
): Promise<{
  events: TranscriptEvent[];
  olderCursor?: string;
  turnOutline?: TranscriptTurnOutline[];
}> {
  return transcriptWindow.attachTurnOutline(
    sessionPathIndex(),
    appSessionId,
    chainProviderSessionIds,
    initialEvents,
    initialOlderCursor,
    role,
  );
}

export function loadSessionTurnSlice(
  appSessionId: string,
  chainProviderSessionIds: string[],
  turnRange: TranscriptTurnRange,
  role: SessionRole = 'primary',
): Promise<{ events: TranscriptEvent[]; turnRange: TranscriptTurnRange }> {
  return transcriptWindow.loadTurnSlice(
    sessionPathIndex(),
    appSessionId,
    chainProviderSessionIds,
    turnRange,
    role,
  );
}

/**
 * A page of the transcript DROIDEX is writing for a session still open. The
 * history index learns of that file only when the session closes.
 */
export function loadOpenTranscriptWindow(
  appSessionId: string,
  path: string,
  opts?: TranscriptWindowOptions,
): Promise<TranscriptWindow> {
  return transcriptWindow.loadOpenWindow(appSessionId, path, opts);
}

export function readFactoryDefaults(home = homedir()): FactoryDefaults {
  const path = join(home, '.factory', 'settings.json');
  if (!existsSync(path)) return {};
  const settings = objectValue(readJson(path)) ?? {};
  const session = objectValue(settings.sessionDefaultSettings) ?? {};
  const missionControlSettings = objectValue(settings.missionModelSettings) ?? {};
  return {
    modelId: firstNonEmpty(stringValue(session.model), stringValue(session.modelId)),
    reasoningEffort: reasoningValue(session.reasoningEffort),
    compactionModel: firstNonEmpty(
      stringValue(settings.compactionModel),
      stringValue(session.compactionModel),
    ),
    compactionTokenLimit: normalizeCompactionTokenLimit(settings.compactionTokenLimit),
    compactionTokenLimitPerModel: normalizeCompactionTokenLimitPerModel(
      settings.compactionTokenLimitPerModel,
    ),
    autonomy: normalizeAutonomy(session.autonomyLevel),
    interactionMode: sessionInteractionModeValue(stringValue(session.interactionMode)),
    specModelId: stringValue(session.specModeModel),
    specReasoningEffort: reasoningValue(session.specModeReasoningEffort),
    missionOrchestratorModelId: stringValue(settings.missionOrchestratorModel),
    missionOrchestratorReasoningEffort: reasoningValue(settings.missionOrchestratorReasoningEffort),
    workerModelId: stringValue(missionControlSettings.workerModel),
    workerReasoningEffort: reasoningValue(missionControlSettings.workerReasoningEffort),
    validatorModelId: stringValue(missionControlSettings.validationWorkerModel),
    validatorReasoningEffort: reasoningValue(
      missionControlSettings.validationWorkerReasoningEffort,
    ),
  };
}

// The worker-maintained file cache is the only owner that populates this path
// mirror. History loads never fall back to a synchronous sessions-tree walk on
// the orchestration thread; a missing path remains unavailable until the boot
// or watcher reconciliation publishes its revisioned delta.
let sessionIndexMemo: Map<string, string> | null = null;

function updateSessionIndex(result: SessionFileReconciliation, files: SessionFileMirror): void {
  if (result.changed === 0) return;
  sessionIndexMemo ??= files.pathIndex();
  for (const providerSessionId of result.removedProviderSessionIds) {
    sessionIndexMemo.delete(providerSessionId);
  }
  for (const entry of result.upserts) {
    sessionIndexMemo.set(entry.providerSessionId, entry.path);
  }
}

export function invalidateSessionIndex(): void {
  sessionIndexMemo = null;
}

function sessionPathIndex(): Map<string, string> {
  sessionIndexMemo ??= new Map();
  return sessionIndexMemo;
}

function countSessionMessages(path: string): number {
  const window = readSessionRawWindow(path, statSync(path).size);
  return parseJsonLines<StoredMessageLine>(window.text).filter((line) => line.type === 'message')
    .length;
}

function contextAccuracy(value: unknown): SessionSummary['contextAccuracy'] | undefined {
  if (value === 'exact' || value === 'estimated') return value;
  return undefined;
}

function sessionPurpose(value?: string): SessionSummary['sessionPurpose'] | undefined {
  return SESSION_PURPOSES.find((purpose) => purpose === value);
}

function sessionInteractionModeValue(
  value?: string,
): SessionSummary['interactionMode'] | undefined {
  if (value === 'auto' || value === 'spec' || value === 'agi') return value;
  return undefined;
}

function workspaceKind(value?: string): SessionSummary['workspaceKind'] | undefined {
  if (value === 'folder' || value === 'none') return value;
  return undefined;
}
