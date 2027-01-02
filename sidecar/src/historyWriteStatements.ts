import type { DatabaseSync, StatementSync } from 'node:sqlite';

import type { PersistedChildSession } from './history.js';
import type { PersistedEventMetadata } from './historyPersistenceProtocol.js';
import type { SessionSummary } from '@droidex/protocol';
import { DROID_PROFILE_SCOPE_PREFIX } from './droidProfiles.js';

export const SESSION_SETTINGS = {
  droidProfile: DROID_PROFILE_SCOPE_PREFIX,
  projectTools: 'session.project-tools:',
  startedBy: 'session.started-by:',
  // Apart, since a DROIDEX from before Bot refuses every chat over a starter it does not know.
  startedByBot: 'session.started-by-bot:',
  reportWakes: 'session.report-wakes:',
  botTools: 'session.bot-tools:',
  ultracode: 'session.ultracode:',
  teammate: 'session.teammate:',
  harness: 'session.harness:',
};

const summaryColumns = [
  'provider_session_id',
  'compacted_from_provider_session_ids',
  'session_purpose',
  'interaction_mode',
  'title',
  'cwd',
  'workspace_kind',
  'updated_at',
  'model_id',
  'reasoning_effort',
  'fast_mode',
  'context_window_tokens',
  'compaction_model',
  'autonomy',
  'tokens_in',
  'tokens_out',
  'context_tokens',
  'context_remaining_tokens',
  'context_accuracy',
  'context_updated_at',
  'max_context_tokens',
  'auto_compactions',
];

export class HistoryWriteStatements {
  private readonly insertEvent: StatementSync;
  private readonly readSearchIdentity: StatementSync;
  private readonly upsertSummary: StatementSync;
  private readonly upsertChild: StatementSync;
  private readonly advanceSearchIdentityRevision: StatementSync;
  private readonly saveSetting: StatementSync;

  constructor(db: DatabaseSync) {
    this.insertEvent = db.prepare(`
      INSERT OR IGNORE INTO events (id, source_session_id, app_session_id, kind, ts)
      VALUES (?, ?, ?, ?, ?)
    `);
    this.readSearchIdentity = db.prepare(`
      SELECT app_sessions.provider_session_id, compacted_from_provider_session_ids,
             app_sessions.updated_at, settings.value_json AS droid_profile_json
      FROM app_sessions
      LEFT JOIN settings ON settings.scope = ? || app_sessions.app_session_id
      WHERE app_session_id = ?
    `);
    this.saveSetting = db.prepare(`
      INSERT INTO settings (scope, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(scope) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
      WHERE ? AND settings.value_json <> excluded.value_json
    `);
    this.upsertSummary = db.prepare(`
      INSERT INTO app_sessions (app_session_id, ${summaryColumns.join(', ')})
      VALUES (${['?', ...summaryColumns.map(() => '?')].join(', ')})
      ON CONFLICT(app_session_id) DO UPDATE SET
        (${summaryColumns.join(', ')}) = (${summaryColumns.map((column) => `excluded.${column}`).join(', ')})
    `);
    this.upsertChild = db.prepare(`
      INSERT INTO child_sessions (
        parent_app_session_id,
        child_session_id,
        provider_session_id,
        previous_provider_session_ids,
        role,
        label,
        prompt,
        group_name,
        phase,
        status,
        model_id,
        reasoning_effort,
        spawn_link_kind,
        spawn_link_id,
        transcript_available,
        started_at,
        settled_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(parent_app_session_id, child_session_id) DO UPDATE SET
        provider_session_id = excluded.provider_session_id,
        previous_provider_session_ids = excluded.previous_provider_session_ids,
        role = excluded.role,
        label = excluded.label,
        prompt = excluded.prompt,
        group_name = excluded.group_name,
        phase = excluded.phase,
        status = excluded.status,
        model_id = excluded.model_id,
        reasoning_effort = excluded.reasoning_effort,
        spawn_link_kind = excluded.spawn_link_kind,
        spawn_link_id = excluded.spawn_link_id,
        transcript_available = excluded.transcript_available,
        started_at = excluded.started_at,
        settled_at = excluded.settled_at,
        updated_at = excluded.updated_at
    `);
    this.advanceSearchIdentityRevision = db.prepare(`
      INSERT INTO settings (scope, value_json, updated_at)
      VALUES ('history.search_identity_revision', '1', ?)
      ON CONFLICT(scope) DO UPDATE SET
        value_json = CAST(settings.value_json AS INTEGER) + 1,
        updated_at = excluded.updated_at
    `);
  }

  writeEvent(event: PersistedEventMetadata): number {
    return Number(
      this.insertEvent.run(
        event.id,
        event.sourceSessionId,
        event.appSessionId,
        event.kind,
        event.ts,
      ).changes,
    );
  }

  writeSummary(summary: SessionSummary): boolean {
    const { appSessionId, updatedAt, droidProfile, projectTools, botTools, startedBy } = summary;
    const { reportWakes, ultracode, teammate, leftHarnesses } = summary;
    const profileJson = droidProfile ? JSON.stringify(droidProfile) : null;
    const providerSessionId = summary.providerSessionId ?? appSessionId;
    const providerAliases = JSON.stringify(summary.compactedFromProviderSessionIds ?? []);
    const current = this.readSearchIdentity.get(DROID_PROFILE_SCOPE_PREFIX, appSessionId) as
      | {
          provider_session_id: unknown;
          compacted_from_provider_session_ids: unknown;
          updated_at: unknown;
          droid_profile_json: unknown;
        }
      | undefined;
    if (current && current.droid_profile_json !== profileJson) {
      throw new Error(`Droid profile for session ${appSessionId} cannot change.`);
    }
    const searchIdentityChanged =
      current?.provider_session_id !== providerSessionId ||
      current.compacted_from_provider_session_ids !== providerAliases ||
      current.updated_at !== updatedAt;
    this.upsertSummary.run(
      appSessionId,
      providerSessionId,
      providerAliases,
      summary.sessionPurpose,
      summary.interactionMode,
      summary.title,
      sqlValue(summary.cwd),
      sqlValue(summary.workspaceKind),
      updatedAt,
      sqlValue(summary.modelId),
      sqlValue(summary.reasoningEffort),
      summary.fastMode === undefined ? null : Number(summary.fastMode),
      sqlValue(summary.contextWindowTokens),
      sqlValue(summary.compactionModel),
      sqlValue(summary.autonomy),
      summary.tokensIn,
      summary.tokensOut,
      summary.contextTokens,
      sqlValue(summary.contextRemainingTokens),
      sqlValue(summary.contextAccuracy),
      sqlValue(summary.contextUpdatedAt),
      sqlValue(summary.maxContextTokens),
      sqlValue(summary.autoCompactions),
    );
    const {
      droidProfile: profileScope,
      projectTools: toolsScope,
      startedBy: starterScope,
      startedByBot: botStarterScope,
      reportWakes: wakesScope,
      botTools: botToolsScope,
      ultracode: ultracodeScope,
      teammate: teammateScope,
      harness: harnessScope,
    } = SESSION_SETTINGS;
    if (profileJson) this.saveSetting.run(profileScope + appSessionId, profileJson, updatedAt, 0);
    if (projectTools)
      this.saveSetting.run(toolsScope + appSessionId, JSON.stringify(projectTools), updatedAt, 0);
    if (botTools)
      this.saveSetting.run(botToolsScope + appSessionId, JSON.stringify(botTools), updatedAt, 0);
    if (startedBy) {
      const scope = startedBy.by === 'bot' ? botStarterScope : starterScope;
      this.saveSetting.run(scope + appSessionId, JSON.stringify(startedBy), updatedAt, 1);
    }
    if (reportWakes !== undefined)
      this.saveSetting.run(wakesScope + appSessionId, JSON.stringify(reportWakes), updatedAt, 1);
    if (ultracode !== undefined)
      this.saveSetting.run(ultracodeScope + appSessionId, JSON.stringify(ultracode), updatedAt, 1);
    if (teammate)
      this.saveSetting.run(teammateScope + appSessionId, JSON.stringify(teammate), updatedAt, 1);
    if (leftHarnesses) {
      const { provider, resumeId, canvasTools } = summary;
      const harness = JSON.stringify({ provider, resumeId, canvasTools, left: leftHarnesses });
      this.saveSetting.run(harnessScope + appSessionId, harness, updatedAt, 1);
    }
    return searchIdentityChanged;
  }

  noteSearchIdentityChanges(): void {
    this.advanceSearchIdentityRevision.run(Date.now());
  }

  writeChild(child: PersistedChildSession): void {
    this.upsertChild.run(
      child.parentAppSessionId,
      child.childSessionId,
      sqlValue(child.providerSessionId),
      JSON.stringify(child.previousProviderSessionIds ?? []),
      child.role,
      sqlValue(child.label),
      sqlValue(child.prompt),
      sqlValue(child.group),
      sqlValue(child.phase),
      child.status,
      child.modelId,
      sqlValue(child.reasoningEffort),
      sqlValue(child.spawnLink?.kind),
      sqlValue(child.spawnLink?.id),
      child.transcriptAvailable ? 1 : 0,
      sqlValue(child.startedAt),
      sqlValue(child.settledAt),
      child.updatedAt,
    );
  }
}

function sqlValue(value: string | number | undefined): string | number | null {
  return value ?? null;
}
