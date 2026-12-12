import type { DatabaseSync, StatementSync } from 'node:sqlite';

import type { PersistedChildSession } from './history.js';
import type { PersistedEventMetadata } from './historyPersistenceProtocol.js';
import type { SessionSummary } from '@droidex/protocol';
import { DROID_PROFILE_SCOPE_PREFIX } from './droidProfiles.js';

// A Droid chat has no app transcript to record its first Project tool set.
export const PROJECT_TOOLS_SCOPE_PREFIX = 'session.project-tools:';

export class HistoryWriteStatements {
  private readonly insertEvent: StatementSync;
  private readonly readSearchIdentity: StatementSync;
  private readonly upsertSummary: StatementSync;
  private readonly upsertChild: StatementSync;
  private readonly advanceSearchIdentityRevision: StatementSync;
  private readonly insertSessionSetting: StatementSync;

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
    this.insertSessionSetting = db.prepare(`
      INSERT OR IGNORE INTO settings (scope, value_json, updated_at)
      VALUES (?, ?, ?)
    `);
    this.upsertSummary = db.prepare(`
      INSERT INTO app_sessions (
        app_session_id,
        provider_session_id,
        compacted_from_provider_session_ids,
        session_purpose,
        interaction_mode,
        title,
        cwd,
        workspace_kind,
        updated_at,
        model_id,
        reasoning_effort,
        fast_mode,
        context_window_tokens,
        compaction_model,
        worker_model_id,
        worker_reasoning_effort,
        validator_model_id,
        validator_reasoning_effort,
        autonomy,
        tokens_in,
        tokens_out,
        context_tokens,
        context_remaining_tokens,
        context_accuracy,
        context_updated_at,
        max_context_tokens,
        auto_compactions
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(app_session_id) DO UPDATE SET
        provider_session_id = excluded.provider_session_id,
        compacted_from_provider_session_ids = excluded.compacted_from_provider_session_ids,
        session_purpose = excluded.session_purpose,
        interaction_mode = excluded.interaction_mode,
        title = excluded.title,
        cwd = excluded.cwd,
        workspace_kind = excluded.workspace_kind,
        updated_at = excluded.updated_at,
        model_id = excluded.model_id,
        reasoning_effort = excluded.reasoning_effort,
        fast_mode = excluded.fast_mode,
        context_window_tokens = excluded.context_window_tokens,
        compaction_model = excluded.compaction_model,
        worker_model_id = excluded.worker_model_id,
        worker_reasoning_effort = excluded.worker_reasoning_effort,
        validator_model_id = excluded.validator_model_id,
        validator_reasoning_effort = excluded.validator_reasoning_effort,
        autonomy = excluded.autonomy,
        tokens_in = excluded.tokens_in,
        tokens_out = excluded.tokens_out,
        context_tokens = excluded.context_tokens,
        context_remaining_tokens = excluded.context_remaining_tokens,
        context_accuracy = excluded.context_accuracy,
        context_updated_at = excluded.context_updated_at,
        max_context_tokens = excluded.max_context_tokens,
        auto_compactions = excluded.auto_compactions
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
    const providerSessionId = summary.providerSessionId ?? summary.appSessionId;
    const providerAliases = JSON.stringify(summary.compactedFromProviderSessionIds ?? []);
    const current = this.readSearchIdentity.get(
      DROID_PROFILE_SCOPE_PREFIX,
      summary.appSessionId,
    ) as
      | {
          provider_session_id: unknown;
          compacted_from_provider_session_ids: unknown;
          updated_at: unknown;
          droid_profile_json: unknown;
        }
      | undefined;
    if (
      current &&
      current.droid_profile_json !==
        (summary.droidProfile ? JSON.stringify(summary.droidProfile) : null)
    ) {
      throw new Error(`Droid profile for session ${summary.appSessionId} cannot change.`);
    }
    const searchIdentityChanged =
      current?.provider_session_id !== providerSessionId ||
      current.compacted_from_provider_session_ids !== providerAliases ||
      current.updated_at !== summary.updatedAt;
    this.upsertSummary.run(
      summary.appSessionId,
      providerSessionId,
      providerAliases,
      summary.sessionPurpose,
      summary.interactionMode,
      summary.title,
      sqlValue(summary.cwd),
      sqlValue(summary.workspaceKind),
      summary.updatedAt,
      sqlValue(summary.modelId),
      sqlValue(summary.reasoningEffort),
      summary.fastMode === undefined ? null : Number(summary.fastMode),
      sqlValue(summary.contextWindowTokens),
      sqlValue(summary.compactionModel),
      sqlValue(summary.workerModelId),
      sqlValue(summary.workerReasoningEffort),
      sqlValue(summary.validatorModelId),
      sqlValue(summary.validatorReasoningEffort),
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
    if (summary.droidProfile)
      this.insertSessionSetting.run(
        `${DROID_PROFILE_SCOPE_PREFIX}${summary.appSessionId}`,
        JSON.stringify(summary.droidProfile),
        summary.updatedAt,
      );
    if (summary.projectTools)
      this.insertSessionSetting.run(
        `${PROJECT_TOOLS_SCOPE_PREFIX}${summary.appSessionId}`,
        JSON.stringify(summary.projectTools),
        summary.updatedAt,
      );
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
