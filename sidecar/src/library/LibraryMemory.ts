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
import { repositoryHome } from '../repositoryHome.js';
import {
  buildFtsQuery,
  ftsPrefixTerm,
  parseJson,
  searchWords,
  type LibraryDatabase,
} from './libraryDatabase.js';
import { MemoryRefusals } from './memoryRefusals.js';

const MAX_MEMORY_TEXT_CHARS = 300;
const MAX_MEMORY_SEARCH_RESULTS = 8;
// A teammate is told all it remembers each time its chat opens.
const MAX_TEAMMATE_MEMORY_CHARS = 4_000;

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
  /** The memory this one supersedes; when given, that entry is retired. */
  replacesId?: string;
  /** The one teammate it is for. Kept as personal, so nothing shared ever reads it. */
  teammateId?: string;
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
  /** Those of every workspace and Project, not only the ones named here. */
  everywhere?: boolean;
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
  teammate_id: string | null;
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
    ...(row.teammate_id ? { teammateId: row.teammate_id } : {}),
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

/** The Library's order: who the user is first, then rules, then the rest, newest first. */
const UI_ORDER = `CASE
  WHEN m.scope IN ('profile', 'preference') THEN 0
  WHEN m.kind = 'rule' THEN 1
  ELSE 2
END ASC, m.updated_at DESC`;

/**
 * The memories every harness shares. `remember` is the only way an entry is
 * written, whoever writes it, so the Library, agents and imports deduplicate
 * and supersede by the same rules.
 */
export class LibraryMemory {
  /** What the user took back or deleted, so that no agent brings it in again by itself. */
  readonly refusals: MemoryRefusals;

  constructor(
    private readonly store: LibraryDatabase,
    private readonly changed: () => void,
    private readonly onRead?: () => void,
  ) {
    this.refusals = new MemoryRefusals(store);
  }

  remember(input: RememberInput): RememberResult {
    const result = this.store.transaction(() => this.rememberInTx(input));
    if (!result.duplicate) this.changed();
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
    const summary = this.store.transaction(() => {
      let importedCount = 0;
      let skippedDuplicateCount = 0;
      let replacedCount = 0;
      for (const item of items) {
        const result = this.rememberInTx(item);
        if (result.duplicate) skippedDuplicateCount += 1;
        else importedCount += 1;
        if (result.replaced) replacedCount += 1;
      }
      return { importedCount, skippedDuplicateCount, replacedCount };
    });
    if (summary.importedCount > 0) this.changed();
    return summary;
  }

  private rememberInTx(input: RememberInput): RememberResult {
    const text = cleanMemoryText(input.text);
    if (!text) throw new Error('Memory text cannot be empty.');
    const workspaceKey = workspaceKeyOf(input.workspaceKey);
    const workspaceLabel =
      trimOrNull(input.workspaceLabel) ?? (workspaceKey ? basename(workspaceKey) : null);
    const projectId = trimOrNull(input.projectId);
    const topics = normalizeTopics(input.topics);

    const isPersonal =
      input.personal === true || input.scope === 'profile' || input.teammateId !== undefined;
    const superseded = input.replacesId ? this.requireRow(input.replacesId) : undefined;
    const place = {
      scope: input.scope,
      workspace: workspaceKey ?? workspaceLabel,
      projectId,
      teammateId: input.teammateId ?? null,
    };
    const duplicate = this.findDuplicate(
      text,
      place,
      isPersonal,
      input.sourceKind,
      input.sourceHash,
      superseded?.id,
    );
    if (duplicate) {
      return { entry: rowToMemory(duplicate), duplicate: true };
    }
    if (input.teammateId) {
      const kept = this.teammateEntries(input.teammateId).filter(({ id }) => id !== superseded?.id);
      const chars = kept.reduce((total, entry) => total + entry.text.length, text.length);
      if (chars > MAX_TEAMMATE_MEMORY_CHARS)
        throw new Error('Your memory is full. Retire or shorten what no longer matters first.');
    }

    const now = Date.now();
    // A teammate's line keeps its place in the list when it is reworded, and no old wording.
    const reworded =
      input.teammateId && superseded?.teammate_id === input.teammateId ? superseded : undefined;
    if (reworded) this.removeRow(reworded.id);
    else if (superseded?.status === 'active') this.setStatus(superseded.id, 'retired', now);

    const id = reworded?.id ?? randomUUID();
    this.store.db
      .prepare(
        `INSERT INTO memories
          (id, scope, kind, text, when_condition, topics_json, personal, status, workspace_key, workspace_label, project_id, project_title, source_kind, source_label, source_session_id, source_quote, source_harness, source_hash, replaces_id, teammate_id, read_count, last_read_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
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
        reworded ? null : (superseded?.id ?? null),
        input.teammateId ?? null,
        reworded?.created_at ?? now,
        now,
      );
    const row = this.rowById(id);
    this.syncFts(row);
    return {
      entry: rowToMemory(row),
      duplicate: false,
      ...(superseded ? { replaced: rowToMemory(superseded) } : {}),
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
      teammateId: current.teammate_id ?? undefined,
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
   * Reverses what an agent did to memory: an entry it added is removed and the
   * one it replaced comes back; an entry it retired is active again.
   */
  undoAgentChange(id: string): void {
    const row = this.requireRow(id);
    const now = Date.now();
    this.store.transaction(() => {
      if (row.status === 'retired' && row.retired_by) {
        this.refuse('retired', row);
        this.setStatus(row.id, 'active', now);
        return;
      }
      if (row.status !== 'active' || row.source_kind !== 'agent') {
        throw new Error('That memory is not an agent change that can be undone.');
      }
      this.refuse('added', row);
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
            project_id = ?, project_title = ?, source_kind = ?, retired_by = ?, retired_reason = ?,
            updated_at = ?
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
          // Once the user has reworded an agent's entry, the words are theirs.
          text === existing.text ? existing.source_kind : 'user',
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
    const deleted = this.store.transaction(() => {
      const idsToDelete: string[] = [];
      if (target.kind === 'topic') {
        const topicKey = target.topicKey.trim().toLowerCase();
        if (!topicKey) return 0;
        const rows = this.store.db
          .prepare(
            "SELECT id, topics_json FROM memories WHERE scope = 'preference' AND teammate_id IS NULL",
          )
          .all() as unknown as { id: string; topics_json: string }[];
        for (const row of rows) {
          const primary = parseJson<string[]>(row.topics_json, [])[0]?.trim().toLowerCase();
          if (primary === topicKey) idsToDelete.push(row.id);
        }
      } else if (target.scope === 'team') {
        const explicitProjectId = trimOrNull(target.projectId);
        const expected = explicitProjectId ?? trimOrNull(target.projectTitle) ?? 'general';
        const rows = this.store.db
          .prepare(
            "SELECT id, project_id, project_title FROM memories WHERE scope = 'team' AND teammate_id IS NULL",
          )
          .all() as unknown as {
          id: string;
          project_id: string | null;
          project_title: string | null;
        }[];
        for (const row of rows) {
          const key = row.project_id ?? row.project_title ?? 'general';
          if (key === expected) {
            idsToDelete.push(row.id);
          }
        }
      } else {
        const rawKey = trimOrNull(target.workspaceKey);
        const resolvedKey = rawKey ? workspaceKeyOf(rawKey) : null;
        const expected = resolvedKey ?? rawKey ?? trimOrNull(target.workspaceLabel) ?? 'general';
        const rows = this.store.db
          .prepare(
            "SELECT id, workspace_key, workspace_label FROM memories WHERE scope = 'workspace' AND teammate_id IS NULL",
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
          }
        }
      }
      for (const id of idsToDelete) this.deleteRow(id);
      return idsToDelete.length;
    });
    if (deleted > 0) this.changed();
    return deleted;
  }

  bulk(action: MemoryBulkAction, ids: readonly string[]): number {
    const now = Date.now();
    const affected = this.store.transaction(() => {
      let count = 0;
      for (const id of ids) {
        const row = this.findRow(id);
        if (!row) continue;
        if (action === 'delete_selected') {
          this.deleteRow(row.id);
        } else if (row.status === 'active') {
          this.setStatus(row.id, 'retired', now);
        } else {
          continue;
        }
        count += 1;
      }
      return count;
    });
    if (affected > 0) this.changed();
    return affected;
  }

  /**
   * What an agent finds: active entries that apply where it is working, at
   * most eight. Personal entries need a reason, and every one read is logged.
   */
  search(input: SearchMemoriesInput, { recordReads = true } = {}): MemoryEntry[] {
    if (input.personal && !input.reason?.trim()) {
      throw new Error('Reading personal memory requires a clear non-empty reason.');
    }
    const limit = Math.min(
      Math.max(input.limit ?? MAX_MEMORY_SEARCH_RESULTS, 1),
      MAX_MEMORY_SEARCH_RESULTS,
    );
    // An entry with no workspace or project recorded applies everywhere.
    const clauses = ["m.status = 'active'", 'm.teammate_id IS NULL'];
    const params: (string | number)[] = [];
    if (!input.everywhere) {
      clauses.push(
        "(m.scope != 'workspace' OR m.workspace_key IS NULL OR m.workspace_key = ?)",
        "(m.scope != 'team' OR m.project_id IS NULL OR m.project_id = ?)",
      );
      params.push(workspaceKeyOf(input.workspaceKey) ?? '', input.projectId?.trim() ?? '');
    }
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
    if (recordReads || input.personal) {
      const loggedPersonal = this.store.transaction(() => this.recordReads(rows, input));
      if (loggedPersonal) this.changed();
      else this.onRead?.();
    }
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
    else this.onRead?.();
    return rowToMemory(this.rowById(row.id));
  }

  /** Looks an entry up without counting it as read. */
  find(idOrPrefix: string): MemoryEntry | undefined {
    const row = this.findRow(idOrPrefix);
    return row ? rowToMemory(row) : undefined;
  }

  list(status: MemoryStatus): MemoryEntry[] {
    const rows = this.store.db
      .prepare(
        'SELECT * FROM memories WHERE status = ? AND teammate_id IS NULL ORDER BY updated_at DESC',
      )
      .all(status) as unknown as MemoryRow[];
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
         WHERE teammate_id IS NULL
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
      .prepare(
        'SELECT status, COUNT(*) AS count FROM memories WHERE teammate_id IS NULL GROUP BY status',
      )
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
             WHERE memories_fts MATCH ? AND m.status = ? AND m.teammate_id IS NULL
             ORDER BY ${UI_ORDER}
             LIMIT ?`,
          )
          .all(ftsExpr, status, sliceLimit) as unknown as MemoryRow[];
        if (ftsRows.length > 0) return ftsRows.map(rowToMemory);
      }
      if (queryText) {
        const like = `%${queryText.toLowerCase()}%`;
        const likeRows = this.store.db
          .prepare(
            `SELECT * FROM memories m
             WHERE status = ?
               AND teammate_id IS NULL
               AND (
                 LOWER(text) LIKE ?
                 OR LOWER(topics_json) LIKE ?
                 OR LOWER(COALESCE(when_condition, '')) LIKE ?
                 OR LOWER(COALESCE(workspace_label, '')) LIKE ?
                 OR LOWER(COALESCE(project_title, '')) LIKE ?
                 OR LOWER(COALESCE(source_label, '')) LIKE ?
               )
             ORDER BY ${UI_ORDER}
             LIMIT ?`,
          )
          .all(status, like, like, like, like, like, like, sliceLimit) as unknown as MemoryRow[];
        return likeRows.map(rowToMemory);
      }
      const rows = this.store.db
        .prepare(
          `SELECT * FROM memories m
           WHERE status = ? AND teammate_id IS NULL
           ORDER BY ${UI_ORDER}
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

  /** What one teammate remembers, oldest first. */
  teammateEntries(teammateId: string): MemoryEntry[] {
    const rows = this.store.db
      .prepare(
        "SELECT * FROM memories WHERE status = 'active' AND teammate_id = ? ORDER BY created_at, id",
      )
      .all(teammateId) as unknown as MemoryRow[];
    return rows.map(rowToMemory);
  }

  /** What a teammate is told it remembers: in a folder what holds there, without one all of it. */
  teammateLines(teammateId: string, folder: string | undefined): string | undefined {
    const here = workspaceKeyOf(folder);
    const lines = this.teammateEntries(teammateId)
      .filter(
        ({ scope, workspaceKey }) =>
          !folder || scope !== 'workspace' || !workspaceKey || workspaceKey === here,
      )
      .map(({ id, scope, workspaceLabel, whenCondition, text }) => {
        const where = scope === 'workspace' && workspaceLabel ? ` (${workspaceLabel})` : '';
        return `- [${id.slice(0, 8)}]${where} ${whenCondition ? `${whenCondition}: ` : ''}${text}`;
      });
    return lines.length > 0
      ? ['What you remember. The ids are for memory_update and memory_retire.', ...lines].join('\n')
      : undefined;
  }

  /** Forgets all a removed teammate remembered. */
  removeTeammate(teammateId: string): void {
    const rows = this.store.db
      .prepare('SELECT id FROM memories WHERE teammate_id = ?')
      .all(teammateId) as unknown as { id: string }[];
    this.bulk(
      'delete_selected',
      rows.map(({ id }) => id),
    );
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
    place: {
      scope: MemoryScope;
      workspace: string | null;
      projectId: string | null;
      teammateId: string | null;
    },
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
           AND teammate_id IS ?
           AND id != ?
         LIMIT 1`,
      )
      .get(
        place.scope,
        personal ? 1 : 0,
        text,
        place.workspace ?? '',
        place.projectId ?? '',
        place.teammateId,
        supersededId ?? '',
      ) as MemoryRow | undefined;
  }

  private setStatus(id: string, status: MemoryStatus, now: number): void {
    this.store.db
      .prepare(
        'UPDATE memories SET status = ?, retired_by = NULL, retired_reason = NULL, updated_at = ? WHERE id = ?',
      )
      .run(status, now, id);
    this.syncFts(this.rowById(id));
  }

  private deleteRow(id: string): void {
    this.refuse('added', this.rowById(id));
    this.removeRow(id);
  }

  // A personal entry is never learned, so nothing of a deleted one is kept.
  private refuse(refused: 'added' | 'retired', row: MemoryRow): void {
    if (row.personal === 1) return;
    const workspaceKey = row.scope === 'workspace' ? row.workspace_key : null;
    this.refusals.add(refused, row.text, workspaceKey);
    if (refused === 'added' && row.source_quote)
      this.refusals.add(refused, row.source_quote, workspaceKey);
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
