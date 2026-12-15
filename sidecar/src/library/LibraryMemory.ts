import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type {
  LibraryHarnessKey,
  MemoryBulkAction,
  MemoryEntry,
  MemoryGroupTarget,
  MemoryKind,
  MemoryScope,
  MemorySourceKind,
  MemoryStatus,
  PersonalAccessEntry,
  ProviderKind,
} from '@droidex/protocol';
import { factStatement, type FactList } from '../projects/factList.js';
import type { ProjectFiles } from '../projects/projectFiles.js';
import { repositoryHome } from '../repositoryHome.js';
import {
  buildFtsQuery,
  ftsPrefixTerm,
  parseJson,
  searchWords,
  type LibraryDatabase,
} from './libraryDatabase.js';
import { cleanCandidateLine, factListCandidateHashes } from './libraryImport.js';

const MAX_MEMORY_TEXT_CHARS = 300;
const FACT_LIST_LABEL_PREFIXES = [
  'Team notes · ',
  'Workspace memory · ',
  'DROIDEX team notes · ',
  'DROIDEX project notes · ',
  'DROIDEX workspace memory · ',
] as const;

function isFactListLabel(label: string | null): boolean {
  return label !== null && FACT_LIST_LABEL_PREFIXES.some((prefix) => label.startsWith(prefix));
}
const MAX_MEMORY_SEARCH_RESULTS = 8;

// Agents search with the user's question ("what do I like?"); these words
// carry the question, not its subject.
const QUESTION_WORDS = new Set(
  (
    'what which who how why do does did is are am was be can me my you your we our us ' +
    'the an of to in on for about and or it that this any know tell ' +
    // Asking what the user likes is asking for their preferences, not the word "like".
    'i like likes prefer prefers preference preferences love want'
  ).split(' '),
);

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'have',
  'when',
  'always',
  'never',
  'use',
  'avoid',
  'prefer',
  'keep',
  'make',
  'only',
  'into',
  'over',
  'your',
  'should',
  'must',
  'dont',
  'not',
  'all',
  'any',
  'but',
  'are',
  'was',
]);

interface RememberInput {
  scope: MemoryScope;
  kind: MemoryKind;
  text: string;
  whenCondition?: string;
  topics?: readonly string[];
  personal?: boolean;
  /** Any folder of the workspace; stored as the repository it belongs to. */
  workspaceKey?: string;
  workspaceLabel?: string;
  projectId?: string;
  projectTitle?: string;
  sourceKind: MemorySourceKind;
  sourceLabel?: string;
  sourceSessionId?: string;
  sourceQuote?: string;
  sourceHarness?: LibraryHarnessKey;
  sourceHash?: string;
  /** The memory this one supersedes. Without it, a rule retires the opposing rule of its own scope. */
  replacesId?: string;
}

interface RememberResult {
  entry: MemoryEntry;
  /** True when an equal memory was already kept, so nothing was written. */
  duplicate: boolean;
  replaced?: MemoryEntry;
}

interface SearchMemoriesInput {
  query?: string;
  scope?: MemoryScope;
  topic?: string;
  personal?: boolean;
  reason?: string;
  limit?: number;
  projectId?: string;
  workspaceKey?: string;
  appSessionId?: string;
  sessionTitle?: string;
  provider?: ProviderKind;
}

interface MemoryReader {
  reason?: string;
  appSessionId?: string;
  sessionTitle?: string;
  provider?: ProviderKind;
}

interface MemoryRow {
  id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  text: string;
  when_condition: string | null;
  topics_json: string;
  personal: number;
  status: MemoryStatus;
  workspace_key: string | null;
  workspace_label: string | null;
  project_id: string | null;
  project_title: string | null;
  source_kind: MemorySourceKind;
  source_label: string | null;
  source_session_id: string | null;
  source_quote: string | null;
  source_harness: LibraryHarnessKey | null;
  source_hash: string | null;
  replaces_id: string | null;
  retired_by: string | null;
  retired_reason: string | null;
  read_count: number;
  last_read_at: number | null;
  created_at: number;
  updated_at: number;
}

interface PersonalAccessRow {
  id: string;
  memory_id: string;
  memory_text: string;
  app_session_id: string | null;
  session_title: string | null;
  provider: ProviderKind | null;
  reason: string;
  accessed_at: number;
}

function rowToMemory(row: MemoryRow): MemoryEntry {
  return {
    id: row.id,
    scope: row.scope,
    kind: row.kind,
    text: row.text,
    ...(row.when_condition ? { whenCondition: row.when_condition } : {}),
    topics: parseJson<string[]>(row.topics_json, []),
    personal: row.personal === 1,
    status: row.status,
    ...(row.workspace_key ? { workspaceKey: row.workspace_key } : {}),
    ...(row.workspace_label ? { workspaceLabel: row.workspace_label } : {}),
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.project_title ? { projectTitle: row.project_title } : {}),
    sourceKind: row.source_kind,
    ...(row.source_label ? { sourceLabel: row.source_label } : {}),
    ...(row.source_session_id ? { sourceSessionId: row.source_session_id } : {}),
    ...(row.source_quote ? { sourceQuote: row.source_quote } : {}),
    ...(row.source_harness ? { sourceHarness: row.source_harness } : {}),
    ...(row.replaces_id ? { replacesId: row.replaces_id } : {}),
    ...(row.retired_by ? { retiredBy: row.retired_by } : {}),
    ...(row.retired_reason ? { retiredReason: row.retired_reason } : {}),
    readCount: row.read_count,
    ...(row.last_read_at ? { lastReadAt: row.last_read_at } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToPersonalAccess(row: PersonalAccessRow): PersonalAccessEntry {
  return {
    id: row.id,
    memoryId: row.memory_id,
    memoryText: row.memory_text,
    ...(row.app_session_id ? { appSessionId: row.app_session_id } : {}),
    ...(row.session_title ? { sessionTitle: row.session_title } : {}),
    ...(row.provider ? { provider: row.provider } : {}),
    reason: row.reason,
    accessedAt: row.accessed_at,
  };
}

function trimOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed;
}

/** One line, bounded: the form every memory is stored and compared in. */
function cleanMemoryText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_TEXT_CHARS);
}

function normalizeTopics(topics?: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of topics ?? []) {
    const clean = raw.trim().toLowerCase().replace(/^#/, '').slice(0, 40);
    if (clean) out.add(clean);
    if (out.size >= 8) break;
  }
  return [...out];
}

/** The repository a folder belongs to, so every worktree of it shares one memory. */
export function workspaceKeyOf(folder: string | null | undefined): string | null {
  const trimmed = trimOrNull(folder);
  return trimmed ? repositoryHome(trimmed) : null;
}

/** A null patch field clears the column, an absent one keeps it. */
function patchedText(next: string | null | undefined, current: string | null): string | null {
  if (next === undefined) return current;
  return next === null ? null : trimOrNull(next);
}

function significantTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return new Set(words);
}

function hasOpposingDirective(a: string, b: string): boolean {
  const negRe = /\b(never|don't|do not|avoid|no |stop |disable|without)\b/i;
  const posRe = /\b(always|prefer|use |enable|must |default to|require)\b/i;
  return (negRe.test(a) && posRe.test(b)) || (posRe.test(a) && negRe.test(b));
}

/**
 * The memories every harness shares. `remember` is the only way an entry is
 * written, whoever writes it, so the Library, agents and imports deduplicate
 * and supersede by the same rules.
 */
export class LibraryMemory {
  constructor(
    private readonly store: LibraryDatabase,
    private readonly changed: () => void,
    private readonly projectFiles?: ProjectFiles,
  ) {}

  remember(input: RememberInput): RememberResult {
    const { mutated, ...result } = this.store.transaction(() => this.rememberInTx(input));
    if (!result.duplicate || mutated) this.changed();
    return result;
  }

  /** Inserts a batch in one SQLite transaction and emits a single change notification. */
  rememberMany(items: readonly RememberInput[]): {
    importedCount: number;
    skippedDuplicateCount: number;
    replacedCount: number;
  } {
    if (items.length === 0) {
      return { importedCount: 0, skippedDuplicateCount: 0, replacedCount: 0 };
    }
    const { mutated, ...summary } = this.store.transaction(() => {
      let importedCount = 0;
      let skippedDuplicateCount = 0;
      let replacedCount = 0;
      let anyMutated = false;
      for (const item of items) {
        const result = this.rememberInTx(item);
        if (result.duplicate) skippedDuplicateCount += 1;
        else importedCount += 1;
        if (result.replaced) replacedCount += 1;
        if (result.mutated) anyMutated = true;
      }
      return { importedCount, skippedDuplicateCount, replacedCount, mutated: anyMutated };
    });
    if (summary.importedCount > 0 || mutated) this.changed();
    return summary;
  }

  private rememberInTx(input: RememberInput): RememberResult & { mutated?: boolean } {
    const text = cleanMemoryText(input.text);
    if (!text) throw new Error('Memory text cannot be empty.');
    const workspaceKey = workspaceKeyOf(input.workspaceKey);
    const workspaceLabel =
      trimOrNull(input.workspaceLabel) ?? (workspaceKey ? basename(workspaceKey) : null);
    const projectId = trimOrNull(input.projectId);
    const topics = normalizeTopics(input.topics);

    const isPersonal = input.personal === true || input.scope === 'profile';
    const superseded = input.replacesId ? this.requireRow(input.replacesId) : undefined;
    const place = { scope: input.scope, workspace: workspaceKey ?? workspaceLabel, projectId };
    const duplicate = this.findDuplicate(
      text,
      place,
      isPersonal,
      input.sourceKind,
      input.sourceHash,
      superseded?.id,
    );
    if (duplicate) {
      // Promote a FactList-owned row to independent ownership when recorded directly
      // (user, MCP, or external import) so removing the note cannot retire it later.
      if (
        duplicate.status === 'active' &&
        isFactListLabel(duplicate.source_label) &&
        !isFactListLabel(trimOrNull(input.sourceLabel))
      ) {
        const mergedTopics =
          topics.length > 0 ? topics : parseJson<string[]>(duplicate.topics_json, []);
        this.store.db
          .prepare(
            `UPDATE memories SET
              kind = ?, when_condition = COALESCE(?, when_condition), topics_json = ?,
              source_kind = ?, source_label = ?, source_session_id = ?, source_quote = ?,
              source_harness = ?, source_hash = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            input.kind === 'rule' ? 'rule' : duplicate.kind,
            trimOrNull(input.whenCondition),
            JSON.stringify(mergedTopics),
            input.sourceKind,
            trimOrNull(input.sourceLabel),
            trimOrNull(input.sourceSessionId),
            trimOrNull(input.sourceQuote),
            input.sourceHarness ?? null,
            input.sourceHash ?? null,
            Date.now(),
            duplicate.id,
          );
        const updated = this.rowById(duplicate.id);
        this.syncFts(updated);
        return { entry: rowToMemory(updated), duplicate: true, mutated: true };
      }
      return { entry: rowToMemory(duplicate), duplicate: true };
    }

    const replaced =
      superseded ?? (input.kind === 'rule' ? this.findOpposingRule(text, place) : undefined);
    const now = Date.now();
    if (replaced?.status === 'active') this.setStatus(replaced.id, 'retired', now);

    const id = randomUUID();
    this.store.db
      .prepare(
        `INSERT INTO memories
          (id, scope, kind, text, when_condition, topics_json, personal, status, workspace_key, workspace_label, project_id, project_title, source_kind, source_label, source_session_id, source_quote, source_harness, source_hash, replaces_id, read_count, last_read_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      )
      .run(
        id,
        input.scope,
        input.kind,
        text,
        trimOrNull(input.whenCondition),
        JSON.stringify(topics),
        isPersonal ? 1 : 0,
        workspaceKey,
        workspaceLabel,
        projectId,
        trimOrNull(input.projectTitle),
        input.sourceKind,
        trimOrNull(input.sourceLabel),
        trimOrNull(input.sourceSessionId),
        trimOrNull(input.sourceQuote),
        input.sourceHarness ?? null,
        input.sourceHash ?? null,
        replaced?.id ?? null,
        now,
        now,
      );
    const row = this.rowById(id);
    this.syncFts(row);
    return {
      entry: rowToMemory(row),
      duplicate: false,
      ...(replaced ? { replaced: rowToMemory(replaced) } : {}),
    };
  }

  /**
   * An agent's edit. It supersedes the entry with a new one rather than
   * rewriting it, so the Library can show what changed and undo it.
   */
  revise(input: {
    id: string;
    text?: string;
    whenCondition?: string;
    topics?: readonly string[];
    reason: string;
    sourceLabel: string;
    sourceSessionId?: string;
  }): RememberResult {
    const current = this.requireRow(input.id);
    if (current.status !== 'active') throw new Error('Only an active memory can be updated.');
    return this.remember({
      scope: current.scope,
      kind: current.kind,
      text: input.text ?? current.text,
      whenCondition: input.whenCondition ?? current.when_condition ?? undefined,
      topics: input.topics ?? parseJson<string[]>(current.topics_json, []),
      personal: current.personal === 1,
      workspaceKey: current.workspace_key ?? undefined,
      workspaceLabel: current.workspace_label ?? undefined,
      projectId: current.project_id ?? undefined,
      projectTitle: current.project_title ?? undefined,
      sourceKind: 'agent',
      sourceLabel: input.sourceLabel,
      sourceSessionId: input.sourceSessionId,
      sourceQuote: input.reason,
      sourceHarness: current.source_harness ?? undefined,
      replacesId: current.id,
    });
  }

  /** Takes an entry out of use and records who asked and why, so the user can put it back. */
  retire(id: string, by: { label: string; reason: string }): MemoryEntry {
    const row = this.requireRow(id);
    if (row.status !== 'active') return rowToMemory(row);
    const retired = this.store.transaction(() => {
      this.store.db
        .prepare(
          "UPDATE memories SET status = 'retired', retired_by = ?, retired_reason = ?, updated_at = ? WHERE id = ?",
        )
        .run(by.label.trim(), by.reason.trim().slice(0, 300), Date.now(), row.id);
      const next = this.rowById(row.id);
      this.syncFts(next);
      return rowToMemory(next);
    });
    this.changed();
    return retired;
  }

  /**
   * Retires active memories originating from a DROIDEX FactList (mirrored via
   * ProjectService or imported/backfilled from NOTES.md / workspace memory).
   * Never retires independent agent facts, user memories, or external imports.
   */
  retireMatching(input: {
    scope: MemoryScope;
    text: string;
    sourcePath?: string;
    projectId?: string;
    workspaceKey?: string;
    label: string;
    reason: string;
  }): number {
    const text = cleanMemoryText(input.text);
    if (!text) return 0;
    const workspaceKey = workspaceKeyOf(input.workspaceKey) ?? '';
    const projectId = trimOrNull(input.projectId) ?? '';
    const statement = cleanMemoryText(factStatement(text));
    const targetKey = statement.toLowerCase();
    const legacyCleanedKey = cleanMemoryText(factStatement(cleanCandidateLine(text))).toLowerCase();
    // Pre-fix FactList backfills clipped statements longer than 280 chars with "...".
    const legacyClippedKeys = new Set<string>();
    for (const candidate of [targetKey, legacyCleanedKey]) {
      if (candidate.length > 280) {
        legacyClippedKeys.add(`${candidate.slice(0, 277).trimEnd()}...`);
      }
    }

    const matchedById = new Map<string, MemoryRow>();

    // 1. Exact FactList file + statement hash match (covers mirrored notes and imports,
    //    including pre-fix imports that were misclassified as personal/profile or cleaned).
    if (input.sourcePath) {
      const hashes = factListCandidateHashes(input.sourcePath, text);
      if (hashes.length > 0) {
        const placeholders = hashes.map(() => '?').join(', ');
        const hashedRows = this.store.db
          .prepare(
            `SELECT * FROM memories
             WHERE status = 'active' AND source_hash IN (${placeholders})`,
          )
          .all(...hashes) as unknown as MemoryRow[];
        for (const row of hashedRows) matchedById.set(row.id, row);
      }
    }

    // 2. Fallback for legacy FactList import rows whose stored source_hash is absent or
    //    used a synthetic path; never matches independent agent facts or external imports.
    const importCandidates = this.store.db
      .prepare(
        `SELECT * FROM memories
         WHERE status = 'active' AND scope = ?
           AND source_kind = 'import'
           AND COALESCE(project_id, '') = ?
           AND COALESCE(workspace_key, '') = ?`,
      )
      .all(input.scope, projectId, workspaceKey) as unknown as MemoryRow[];
    for (const row of importCandidates) {
      if (matchedById.has(row.id)) continue;
      const normalized = cleanMemoryText(row.text).toLowerCase();
      const statementKey = cleanMemoryText(factStatement(row.text)).toLowerCase();
      const isLegacyClipped = legacyClippedKeys.has(normalized);
      const isFactListImport = isFactListLabel(row.source_label);
      const hasFactAttribution = statementKey !== normalized && statementKey === targetKey;
      const textMatches =
        normalized === targetKey ||
        statementKey === targetKey ||
        normalized === legacyCleanedKey ||
        isLegacyClipped;
      if ((isFactListImport && textMatches) || hasFactAttribution) {
        matchedById.set(row.id, row);
      }
    }

    const rows = [...matchedById.values()];
    if (rows.length === 0) return 0;
    const now = Date.now();
    const label = input.label.trim();
    const reason = input.reason.trim().slice(0, 300);
    this.store.transaction(() => {
      const stmt = this.store.db.prepare(
        "UPDATE memories SET status = 'retired', retired_by = ?, retired_reason = ?, updated_at = ? WHERE id = ?",
      );
      for (const row of rows) {
        stmt.run(label, reason, now, row.id);
        this.syncFts(this.rowById(row.id));
      }
    });
    this.changed();
    return rows.length;
  }

  /**
   * Reverses what an agent did to memory: an entry it added is removed and the
   * one it replaced comes back; an entry it retired is active again.
   */
  undoAgentChange(id: string): void {
    const row = this.requireRow(id);
    const now = Date.now();
    this.store.transaction(() => {
      if (row.status === 'retired' && row.retired_by) {
        this.setStatus(row.id, 'active', now);
        return;
      }
      if (row.status !== 'active' || row.source_kind !== 'agent') {
        throw new Error('That memory is not an agent change that can be undone.');
      }
      this.removeRow(row.id);
      const replaced = row.replaces_id ? this.findRow(row.replaces_id) : undefined;
      if (replaced?.status === 'retired') this.setStatus(replaced.id, 'active', now);
    });
    this.changed();
  }

  /** The user's own edit in the Library, applied in place. */
  update(input: {
    id: string;
    text?: string;
    scope?: MemoryScope;
    kind?: MemoryKind;
    whenCondition?: string | null;
    topics?: string[];
    personal?: boolean;
    status?: MemoryStatus;
    workspaceKey?: string | null;
    workspaceLabel?: string | null;
    projectId?: string | null;
    projectTitle?: string | null;
  }): MemoryEntry {
    const existing = this.requireRow(input.id);
    const text = input.text === undefined ? existing.text : cleanMemoryText(input.text);
    if (!text) throw new Error('Memory text cannot be empty.');
    const scope = input.scope ?? existing.scope;
    const status = input.status ?? existing.status;
    const personal = input.personal ?? (scope === 'profile' || existing.personal === 1);
    const workspaceKey =
      input.workspaceKey === undefined
        ? existing.workspace_key
        : workspaceKeyOf(input.workspaceKey);

    const updated = this.store.transaction(() => {
      this.store.db
        .prepare(
          `UPDATE memories SET
            text = ?, scope = ?, kind = ?, when_condition = ?, topics_json = ?,
            personal = ?, status = ?, workspace_key = ?, workspace_label = ?,
            project_id = ?, project_title = ?, retired_by = ?, retired_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          text,
          scope,
          input.kind ?? existing.kind,
          patchedText(input.whenCondition, existing.when_condition),
          input.topics ? JSON.stringify(normalizeTopics(input.topics)) : existing.topics_json,
          personal ? 1 : 0,
          status,
          workspaceKey,
          patchedText(input.workspaceLabel, existing.workspace_label),
          patchedText(input.projectId, existing.project_id),
          patchedText(input.projectTitle, existing.project_title),
          status === 'retired' ? existing.retired_by : null,
          status === 'retired' ? existing.retired_reason : null,
          Date.now(),
          existing.id,
        );
      const row = this.rowById(existing.id);
      this.syncFts(row);
      return rowToMemory(row);
    });
    this.changed();
    return updated;
  }

  delete(id: string): boolean {
    return this.bulk('delete_selected', [id]) > 0;
  }

  /** Deletes every memory belonging to a UI topic or workspace/team area directly in SQLite. */
  deleteGroup(target: MemoryGroupTarget): number {
    const projectIds = new Set<string>();
    const workspaceKeys = new Set<string>();
    const deleted = this.store.transaction(() => {
      const idsToDelete: string[] = [];
      if (target.kind === 'topic') {
        const topicKey = target.topicKey.trim().toLowerCase();
        if (!topicKey) return 0;
        const rows = this.store.db
          .prepare("SELECT id, topics_json FROM memories WHERE scope = 'preference'")
          .all() as unknown as { id: string; topics_json: string }[];
        for (const row of rows) {
          const primary = parseJson<string[]>(row.topics_json, [])[0]?.trim().toLowerCase();
          if (primary === topicKey) idsToDelete.push(row.id);
        }
      } else if (target.scope === 'team') {
        const explicitProjectId = trimOrNull(target.projectId);
        if (explicitProjectId) projectIds.add(explicitProjectId);
        const expected = explicitProjectId ?? trimOrNull(target.projectTitle) ?? 'general';
        const rows = this.store.db
          .prepare("SELECT id, project_id, project_title FROM memories WHERE scope = 'team'")
          .all() as unknown as {
          id: string;
          project_id: string | null;
          project_title: string | null;
        }[];
        for (const row of rows) {
          const key = row.project_id ?? row.project_title ?? 'general';
          if (key === expected) {
            idsToDelete.push(row.id);
            if (row.project_id) projectIds.add(row.project_id);
          }
        }
      } else {
        const rawKey = trimOrNull(target.workspaceKey);
        const resolvedKey = rawKey ? workspaceKeyOf(rawKey) : null;
        if (resolvedKey ?? rawKey) workspaceKeys.add(resolvedKey ?? rawKey ?? '');
        const expected = resolvedKey ?? rawKey ?? trimOrNull(target.workspaceLabel) ?? 'general';
        const rows = this.store.db
          .prepare(
            "SELECT id, workspace_key, workspace_label FROM memories WHERE scope = 'workspace'",
          )
          .all() as unknown as {
          id: string;
          workspace_key: string | null;
          workspace_label: string | null;
        }[];
        for (const row of rows) {
          const key = row.workspace_key ?? row.workspace_label ?? 'general';
          if ((rawKey && row.workspace_key === rawKey) || key === expected) {
            idsToDelete.push(row.id);
            if (row.workspace_key) workspaceKeys.add(row.workspace_key);
          }
        }
      }
      for (const id of idsToDelete) this.removeRow(id);
      return idsToDelete.length;
    });
    if (this.projectFiles && target.kind === 'area') {
      if (target.scope === 'team') {
        for (const projectId of projectIds) {
          try {
            this.projectFiles.notesForProjectId(projectId).clear();
          } catch {
            // Skip malformed legacy project ids that cannot resolve to a notes file.
          }
        }
      } else {
        for (const workspaceKey of workspaceKeys) {
          this.projectFiles.memory(workspaceKey)?.clear();
        }
      }
    }
    if (deleted > 0) this.changed();
    return deleted;
  }

  bulk(action: MemoryBulkAction, ids: readonly string[]): number {
    const now = Date.now();
    const deletedRows: MemoryRow[] = [];
    const affected = this.store.transaction(() => {
      let count = 0;
      for (const id of ids) {
        const row = this.findRow(id);
        if (!row) continue;
        if (action === 'delete_selected') {
          this.removeRow(row.id);
          deletedRows.push(row);
        } else if (row.status === 'active') {
          this.setStatus(row.id, 'retired', now);
        } else {
          continue;
        }
        count += 1;
      }
      return count;
    });
    for (const row of deletedRows) this.removeFromFactList(row);
    if (affected > 0) this.changed();
    return affected;
  }

  private removeFromFactList(row: MemoryRow): void {
    if (!this.projectFiles) return;
    let list: FactList | undefined;
    if (row.scope === 'team' && row.project_id) {
      try {
        list = this.projectFiles.notesForProjectId(row.project_id);
      } catch {
        return;
      }
    } else if (row.scope === 'workspace' && row.workspace_key) {
      list = this.projectFiles.memory(row.workspace_key);
    }
    if (!list) return;
    const targetKey = cleanMemoryText(row.text).toLowerCase();
    for (const fact of list.read()) {
      if (cleanMemoryText(factStatement(fact.text)).toLowerCase() === targetKey) {
        list.remove(fact.id);
      }
    }
  }

  /**
   * What an agent finds: active entries that apply where it is working, at
   * most eight. Personal entries need a reason, and every one read is logged.
   */
  search(input: SearchMemoriesInput): MemoryEntry[] {
    if (input.personal && !input.reason?.trim()) {
      throw new Error('Reading personal memory requires a clear non-empty reason.');
    }
    const limit = Math.min(
      Math.max(input.limit ?? MAX_MEMORY_SEARCH_RESULTS, 1),
      MAX_MEMORY_SEARCH_RESULTS,
    );
    // An entry with no workspace or project recorded applies everywhere.
    const clauses = [
      "m.status = 'active'",
      "(m.scope != 'workspace' OR m.workspace_key IS NULL OR m.workspace_key = ?)",
      "(m.scope != 'team' OR m.project_id IS NULL OR m.project_id = ?)",
    ];
    const params: (string | number)[] = [
      workspaceKeyOf(input.workspaceKey) ?? '',
      input.projectId?.trim() ?? '',
    ];
    if (!input.personal) clauses.push('m.personal = 0');
    if (input.scope) {
      clauses.push('m.scope = ?');
      params.push(input.scope);
    }
    if (input.topic?.trim()) {
      clauses.push('LOWER(m.topics_json) LIKE ?');
      params.push(`%"${input.topic.trim().toLowerCase()}"%`);
    }

    // Any word may match; FTS rank puts entries that match more of them first.
    const words = searchWords(input.query ?? '')
      .filter((word) => !QUESTION_WORDS.has(word))
      .slice(0, 8);
    let rows: MemoryRow[];
    if (words.length && this.store.hasFts5) {
      rows = this.store.db
        .prepare(
          `SELECT m.* FROM memories_fts
           INNER JOIN memories m ON m.id = memories_fts.memory_id
           WHERE memories_fts MATCH ? AND ${clauses.join(' AND ')}
           ORDER BY memories_fts.rank, m.updated_at DESC
           LIMIT ?`,
        )
        .all(words.map(ftsPrefixTerm).join(' OR '), ...params, limit) as unknown as MemoryRow[];
    } else {
      if (words.length) {
        const wordClause =
          "(LOWER(m.text) LIKE ? OR LOWER(COALESCE(m.when_condition, '')) LIKE ? OR LOWER(m.topics_json) LIKE ?)";
        clauses.push(`(${words.map(() => wordClause).join(' OR ')})`);
        for (const word of words) params.push(`%${word}%`, `%${word}%`, `%${word}%`);
      }
      rows = this.store.db
        .prepare(
          `SELECT m.* FROM memories m
           WHERE ${clauses.join(' AND ')}
           ORDER BY m.read_count DESC, m.updated_at DESC
           LIMIT ?`,
        )
        .all(...params, limit) as unknown as MemoryRow[];
    }

    if (rows.length === 0) return [];
    const loggedPersonal = this.store.transaction(() => this.recordReads(rows, input));
    if (loggedPersonal) this.changed();
    return rows.map(rowToMemory);
  }

  /** One entry by its id or the eight-character prefix the header shows. */
  get(id: string, reader: MemoryReader = {}): MemoryEntry | null {
    const row = this.findRow(id);
    if (!row) return null;
    if (row.personal === 1 && !reader.reason?.trim()) {
      throw new Error('This is a personal memory. Provide a clear reason to read it.');
    }
    const loggedPersonal = this.store.transaction(() => this.recordReads([row], reader));
    if (loggedPersonal) this.changed();
    return rowToMemory(this.rowById(row.id));
  }

  /** Looks an entry up without counting it as read. */
  find(idOrPrefix: string): MemoryEntry | undefined {
    const row = this.findRow(idOrPrefix);
    return row ? rowToMemory(row) : undefined;
  }

  list(status?: MemoryStatus, limit?: number): MemoryEntry[] {
    const rows = (status
      ? limit !== undefined
        ? this.store.db
            .prepare('SELECT * FROM memories WHERE status = ? ORDER BY updated_at DESC LIMIT ?')
            .all(status, limit)
        : this.store.db
            .prepare('SELECT * FROM memories WHERE status = ? ORDER BY updated_at DESC')
            .all(status)
      : limit !== undefined
        ? this.store.db
            .prepare('SELECT * FROM memories ORDER BY status ASC, updated_at DESC LIMIT ?')
            .all(limit)
        : this.store.db
            .prepare('SELECT * FROM memories ORDER BY status ASC, updated_at DESC')
            .all()) as unknown as MemoryRow[];
    return rows.map(rowToMemory);
  }

  /**
   * Lists memories for the bounded UI snapshot, prioritizing active profile,
   * preference, and standing rule entries ahead of bulk workspace/team facts so
   * high-priority settings are never crowded out by thousands of facts.
   */
  listForSnapshot(limit: number): MemoryEntry[] {
    const rows = this.store.db
      .prepare(
        `SELECT * FROM memories
         ORDER BY
           CASE
             WHEN status = 'active' AND scope IN ('profile', 'preference') THEN 0
             WHEN status = 'active' AND kind = 'rule' THEN 1
             WHEN status = 'active' THEN 2
             ELSE 3
           END ASC,
           updated_at DESC,
           id ASC
         LIMIT ?`,
      )
      .all(limit) as unknown as MemoryRow[];
    return rows.map(rowToMemory);
  }

  /** Exact database-wide counts for active and retired memories. */
  counts(): { active: number; retired: number } {
    const rows = this.store.db
      .prepare('SELECT status, COUNT(*) AS count FROM memories GROUP BY status')
      .all() as unknown as { status: string; count: number }[];
    let active = 0;
    let retired = 0;
    for (const row of rows) {
      if (row.status === 'active') active = row.count;
      else if (row.status === 'retired') retired = row.count;
    }
    return { active, retired };
  }

  /**
   * Searches memories directly in SQLite for the authenticated local Library UI
   * so older active entries and retired entries beyond the snapshot cap remain
   * findable without recording agent access log entries.
   */
  searchForUi(
    input: {
      query?: string;
      includeRetired?: boolean;
      limit?: number;
    } = {},
  ): MemoryEntry[] {
    const sliceLimit = Math.min(Math.max(input.limit ?? 250, 1), 500);
    const queryText = input.query?.trim() ?? '';
    const ftsExpr = queryText && this.store.hasFts5 ? buildFtsQuery(queryText) : null;

    const queryStatus = (status: MemoryStatus): MemoryEntry[] => {
      if (ftsExpr) {
        const ftsRows = this.store.db
          .prepare(
            `SELECT m.* FROM memories m
             INNER JOIN memories_fts f ON f.memory_id = m.id
             WHERE memories_fts MATCH ? AND m.status = ?
             ORDER BY
               CASE
                 WHEN m.scope IN ('profile', 'preference') THEN 0
                 WHEN m.kind = 'rule' THEN 1
                 ELSE 2
               END ASC,
               m.updated_at DESC
             LIMIT ?`,
          )
          .all(ftsExpr, status, sliceLimit) as unknown as MemoryRow[];
        if (ftsRows.length > 0) return ftsRows.map(rowToMemory);
      }
      if (queryText) {
        const like = `%${queryText.toLowerCase()}%`;
        const likeRows = this.store.db
          .prepare(
            `SELECT * FROM memories
             WHERE status = ?
               AND (
                 LOWER(text) LIKE ?
                 OR LOWER(topics_json) LIKE ?
                 OR LOWER(COALESCE(when_condition, '')) LIKE ?
                 OR LOWER(COALESCE(workspace_label, '')) LIKE ?
                 OR LOWER(COALESCE(project_title, '')) LIKE ?
                 OR LOWER(COALESCE(source_label, '')) LIKE ?
               )
             ORDER BY
               CASE
                 WHEN scope IN ('profile', 'preference') THEN 0
                 WHEN kind = 'rule' THEN 1
                 ELSE 2
               END ASC,
               updated_at DESC
             LIMIT ?`,
          )
          .all(status, like, like, like, like, like, like, sliceLimit) as unknown as MemoryRow[];
        return likeRows.map(rowToMemory);
      }
      const rows = this.store.db
        .prepare(
          `SELECT * FROM memories
           WHERE status = ?
           ORDER BY
             CASE
               WHEN scope IN ('profile', 'preference') THEN 0
               WHEN kind = 'rule' THEN 1
               ELSE 2
             END ASC,
             updated_at DESC
           LIMIT ?`,
        )
        .all(status, sliceLimit) as unknown as MemoryRow[];
      return rows.map(rowToMemory);
    };

    const active = queryStatus('active');
    if (!input.includeRetired) return active;
    const retired = queryStatus('retired');
    return [...active, ...retired];
  }

  personalReads(limit = 50): PersonalAccessEntry[] {
    const rows = this.store.db
      .prepare('SELECT * FROM personal_access_log ORDER BY accessed_at DESC LIMIT ?')
      .all(limit) as unknown as PersonalAccessRow[];
    return rows.map(rowToPersonalAccess);
  }

  /** The import lines already taken in, retired ones included, so none comes back. */
  importedHashes(): Set<string> {
    const rows = this.store.db
      .prepare('SELECT source_hash FROM memories WHERE source_hash IS NOT NULL')
      .all() as unknown as { source_hash: string }[];
    return new Set(rows.map((row) => row.source_hash));
  }

  private rowById(id: string): MemoryRow {
    return this.store.db
      .prepare('SELECT * FROM memories WHERE id = ?')
      .get(id) as unknown as MemoryRow;
  }

  private findRow(idOrPrefix: string): MemoryRow | undefined {
    const exact = this.store.db.prepare('SELECT * FROM memories WHERE id = ?').get(idOrPrefix) as
      | MemoryRow
      | undefined;
    if (exact || !/^[0-9a-f-]{8,}$/i.test(idOrPrefix)) return exact;
    const matches = this.store.db
      .prepare('SELECT * FROM memories WHERE id LIKE ? LIMIT 2')
      .all(`${idOrPrefix}%`) as unknown as MemoryRow[];
    if (matches.length > 1) {
      throw new Error('That id prefix matches more than one memory. Use the full id.');
    }
    return matches[0];
  }

  private requireRow(idOrPrefix: string): MemoryRow {
    const row = this.findRow(idOrPrefix);
    if (!row) throw new Error('Memory entry not found.');
    return row;
  }

  private findDuplicate(
    text: string,
    place: { scope: MemoryScope; workspace: string | null; projectId: string | null },
    personal: boolean,
    sourceKind: MemorySourceKind,
    sourceHash: string | undefined,
    supersededId: string | undefined,
  ): MemoryRow | undefined {
    if (sourceHash) {
      // Re-importing a file must not resurrect a retired line; explicit live agent writes may re-add it.
      const imported = (
        sourceKind === 'import'
          ? this.store.db.prepare('SELECT * FROM memories WHERE source_hash = ? LIMIT 1')
          : this.store.db.prepare(
              "SELECT * FROM memories WHERE source_hash = ? AND status = 'active' LIMIT 1",
            )
      ).get(sourceHash) as MemoryRow | undefined;
      if (imported) return imported;
    }
    return this.store.db
      .prepare(
        `SELECT * FROM memories
         WHERE status = 'active' AND scope = ? AND personal = ? AND LOWER(text) = LOWER(?)
           AND COALESCE(workspace_key, workspace_label, '') = ?
           AND COALESCE(project_id, '') = ?
           AND id != ?
         LIMIT 1`,
      )
      .get(
        place.scope,
        personal ? 1 : 0,
        text,
        place.workspace ?? '',
        place.projectId ?? '',
        supersededId ?? '',
      ) as MemoryRow | undefined;
  }

  /* A coarse test, kept to non-personal rules of the same scope and place so
     automatic retirement never touches or discloses a personal memory. */
  private findOpposingRule(
    text: string,
    place: { scope: MemoryScope; workspace: string | null; projectId: string | null },
  ): MemoryRow | undefined {
    const tokens = significantTokens(text);
    if (tokens.size < 2) return undefined;
    const rules = this.store.db
      .prepare(
        `SELECT * FROM memories
         WHERE status = 'active' AND kind = 'rule' AND personal = 0 AND scope = ?
           AND COALESCE(workspace_key, workspace_label, '') = ?
           AND COALESCE(project_id, '') = ?`,
      )
      .all(place.scope, place.workspace ?? '', place.projectId ?? '') as unknown as MemoryRow[];
    return rules.find((rule) => {
      if (!hasOpposingDirective(text, rule.text)) return false;
      const ruleTokens = significantTokens(rule.text);
      let shared = 0;
      for (const token of tokens) if (ruleTokens.has(token)) shared += 1;
      return shared >= 2;
    });
  }

  private setStatus(id: string, status: MemoryStatus, now: number): void {
    this.store.db
      .prepare(
        'UPDATE memories SET status = ?, retired_by = NULL, retired_reason = NULL, updated_at = ? WHERE id = ?',
      )
      .run(status, now, id);
    this.syncFts(this.rowById(id));
  }

  private removeRow(id: string): void {
    this.store.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    if (this.store.hasFts5) {
      this.store.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(id);
    }
  }

  /** Counts each read and logs the personal ones; true when any was personal. */
  private recordReads(rows: readonly MemoryRow[], reader: MemoryReader): boolean {
    const now = Date.now();
    const bump = this.store.db.prepare(
      'UPDATE memories SET read_count = read_count + 1, last_read_at = ? WHERE id = ?',
    );
    const log = this.store.db.prepare(
      `INSERT INTO personal_access_log
        (id, memory_id, memory_text, app_session_id, session_title, provider, reason, accessed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let loggedPersonal = false;
    for (const row of rows) {
      bump.run(now, row.id);
      if (row.personal !== 1) continue;
      log.run(
        randomUUID(),
        row.id,
        row.text.slice(0, 140),
        reader.appSessionId ?? null,
        reader.sessionTitle ?? null,
        reader.provider ?? null,
        trimOrNull(reader.reason) ?? 'Requested by agent',
        now,
      );
      loggedPersonal = true;
    }
    return loggedPersonal;
  }

  private syncFts(row: MemoryRow): void {
    if (!this.store.hasFts5) return;
    this.store.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(row.id);
    this.store.db
      .prepare(
        `INSERT INTO memories_fts (memory_id, text, when_condition, topics_text, workspace_label, project_title)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.text,
        row.when_condition ?? '',
        parseJson<string[]>(row.topics_json, []).join(' '),
        row.workspace_label ?? '',
        row.project_title ?? '',
      );
  }
}
