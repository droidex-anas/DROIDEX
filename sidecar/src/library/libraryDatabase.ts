import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class LibraryDatabase {
  readonly db: DatabaseSync;
  readonly hasFts5: boolean;
  private readonly statements = new Map<string, StatementSync>();
  private txDepth = 0;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    try {
      chmodSync(dbPath, 0o600);
    } catch {
      // File may not exist on disk yet before first write on some platforms.
    }
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA temp_store = MEMORY');
    this.db.exec('PRAGMA cache_size = -16000');
    this.db.exec('PRAGMA mmap_size = 67108864');
    this.initSchema();
    this.hasFts5 = this.initFts();
  }

  /** Returns a cached prepared statement for the lifetime of this database handle. */
  stmt(sql: string): StatementSync {
    let compiled = this.statements.get(sql);
    if (!compiled) {
      compiled = this.db.prepare(sql);
      this.statements.set(sql, compiled);
    }
    return compiled;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        ext TEXT NOT NULL DEFAULT '',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        content_hash TEXT,
        source_path TEXT,
        author_kind TEXT NOT NULL DEFAULT 'user',
        app_session_id TEXT,
        provider TEXT,
        model_id TEXT,
        project_id TEXT,
        project_title TEXT,
        thread_title TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        preview_text TEXT NOT NULL DEFAULT '',
        design_link_json TEXT,
        change_link_json TEXT,
        version_count INTEGER NOT NULL DEFAULT 1,
        current_version INTEGER NOT NULL DEFAULT 1,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        is_upload INTEGER NOT NULL DEFAULT 0,
        is_project_file INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artifact_tags (
        artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        tag_lower TEXT NOT NULL,
        PRIMARY KEY (artifact_id, tag_lower)
      );

      CREATE TABLE IF NOT EXISTS artifact_versions (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        content_hash TEXT,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        mime_type TEXT NOT NULL,
        ext TEXT,
        preview_text TEXT NOT NULL DEFAULT '',
        design_link_json TEXT,
        change_link_json TEXT,
        note TEXT,
        author_kind TEXT NOT NULL DEFAULT 'user',
        app_session_id TEXT,
        provider TEXT,
        model_id TEXT,
        created_at INTEGER NOT NULL,
        UNIQUE(artifact_id, version)
      );

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        when_condition TEXT,
        topics_json TEXT NOT NULL DEFAULT '[]',
        personal INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        workspace_key TEXT,
        workspace_label TEXT,
        project_id TEXT,
        project_title TEXT,
        source_kind TEXT NOT NULL DEFAULT 'user',
        source_label TEXT,
        source_session_id TEXT,
        source_quote TEXT,
        source_harness TEXT,
        source_hash TEXT,
        replaces_id TEXT,
        retired_by TEXT,
        retired_reason TEXT,
        teammate_id TEXT,
        read_count INTEGER NOT NULL DEFAULT 0,
        last_read_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_refusals (
        id TEXT PRIMARY KEY,
        refused TEXT NOT NULL,
        text TEXT NOT NULL,
        workspace_key TEXT,
        refused_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_suggestions (
        id TEXT PRIMARY KEY,
        change TEXT NOT NULL,
        text TEXT NOT NULL,
        workspace_key TEXT,
        target_id TEXT,
        said_json TEXT NOT NULL,
        offered INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS personal_access_log (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        memory_text TEXT NOT NULL,
        app_session_id TEXT,
        session_title TEXT,
        provider TEXT,
        reason TEXT NOT NULL,
        accessed_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        preferred_name TEXT NOT NULL DEFAULT '',
        how_to_address TEXT NOT NULL DEFAULT '',
        timezone TEXT NOT NULL DEFAULT '',
        role_title TEXT NOT NULL DEFAULT '',
        working_style TEXT NOT NULL DEFAULT '',
        library_only_harnesses_json TEXT NOT NULL DEFAULT '{"claude":false,"codex":false,"droid":false,"opencode":false}',
        import_completed_at INTEGER,
        updated_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS library_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_context (
        app_session_id TEXT PRIMARY KEY,
        outputs_dir TEXT NOT NULL DEFAULT '',
        project_id TEXT,
        workspace_key TEXT,
        created_at INTEGER NOT NULL
      );
    `);

    this.addMissingColumns('memories', [
      'retired_by TEXT',
      'retired_reason TEXT',
      'teammate_id TEXT',
    ]);
    this.addMissingColumns('artifact_versions', ['ext TEXT']);
    this.addMissingColumns('artifacts', [
      'is_upload INTEGER NOT NULL DEFAULT 0',
      'is_project_file INTEGER NOT NULL DEFAULT 0',
    ]);

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_artifacts_updated ON artifacts (archived, pinned DESC, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_artifacts_snapshot ON artifacts (archived, kind, pinned DESC, updated_at DESC, id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_source_path ON artifacts (source_path) WHERE source_path IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts (project_id) WHERE project_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_artifacts_project_active ON artifacts (archived, project_id, pinned DESC, updated_at DESC, id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_upload_active ON artifacts (archived, is_upload, kind, pinned DESC, updated_at DESC, id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_project_repeat ON artifacts (project_id, title, ext, kind, updated_at DESC) WHERE archived = 0 AND is_project_file = 1;
      CREATE INDEX IF NOT EXISTS idx_artifacts_size ON artifacts (archived, size_bytes DESC, id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_title ON artifacts (archived, title COLLATE NOCASE, id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_created ON artifacts (archived, created_at DESC, id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_session ON artifacts (app_session_id) WHERE app_session_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_artifacts_frame ON artifacts (json_extract(design_link_json,'$.canvasId'),json_extract(design_link_json,'$.frameId')) WHERE kind='design';
      CREATE INDEX IF NOT EXISTS idx_artifact_tags_lower ON artifact_tags (tag_lower, artifact_id);
      CREATE INDEX IF NOT EXISTS idx_artifact_versions_artifact ON artifact_versions (artifact_id, version DESC);
      CREATE INDEX IF NOT EXISTS idx_memories_status_scope ON memories (status, scope, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memories_source_hash ON memories (source_hash) WHERE source_hash IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_memories_workspace ON memories (workspace_key) WHERE workspace_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_memories_project ON memories (project_id) WHERE project_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_personal_access_recent ON personal_access_log (accessed_at DESC);
    `);

    this.backfillArtifactIndexes();
  }

  /**
   * Fills the tag rows and the upload and project flags once, for a Library
   * created by v1.7.18 or earlier, which kept them only in `tags_json`. Remove it
   * when upgrading from those versions is no longer supported.
   */
  private backfillArtifactIndexes(): void {
    const key = 'artifact_index_v2';
    if (this.getMeta(key)) return;
    this.transaction(() => {
      const rows = this.stmt(
        'SELECT id, author_kind, tags_json FROM artifacts',
      ).all() as unknown as {
        id: string;
        author_kind: string;
        tags_json: string;
      }[];
      const updateFlags = this.stmt(
        'UPDATE artifacts SET is_upload = ?, is_project_file = ? WHERE id = ?',
      );
      const insertTag = this.stmt(
        'INSERT OR IGNORE INTO artifact_tags (artifact_id, tag, tag_lower) VALUES (?, ?, ?)',
      );
      for (const row of rows) {
        const tags = parseJson<string[]>(row.tags_json, []);
        let isUpload = 0;
        let isProjectFile = 0;
        for (const tag of tags) {
          const clean = tag.trim();
          if (!clean) continue;
          const lower = clean.toLowerCase();
          if (lower === 'attachment' && row.author_kind === 'user') isUpload = 1;
          if (lower === 'project') isProjectFile = 1;
          insertTag.run(row.id, clean, lower);
        }
        updateFlags.run(isUpload, isProjectFile, row.id);
      }
      this.setMeta(key, String(Date.now()));
    });
  }

  /** A library created before a column existed gains it here; CREATE TABLE alone skips an existing table. */
  private addMissingColumns(table: string, definitions: readonly string[]): void {
    const present = new Set(
      (this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]).map(
        (column) => column.name,
      ),
    );
    for (const definition of definitions) {
      if (!present.has(definition.split(' ')[0] ?? '')) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      }
    }
  }

  private initFts(): boolean {
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS artifacts_fts USING fts5(
          artifact_id UNINDEXED,
          title,
          preview_text,
          tags_text,
          project_title,
          thread_title,
          tokenize = 'unicode61'
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
          memory_id UNINDEXED,
          text,
          when_condition,
          topics_text,
          workspace_label,
          project_title,
          tokenize = 'unicode61'
        );
      `);
      return true;
    } catch {
      return false;
    }
  }

  getMeta(key: string): string | undefined {
    const value = this.stmt('SELECT value FROM library_meta WHERE key = ?').get(key)?.value;
    return typeof value === 'string' ? value : undefined;
  }

  setMeta(key: string, value: string): void {
    this.stmt('INSERT OR REPLACE INTO library_meta (key, value) VALUES (?, ?)').run(key, value);
  }

  transaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      const savepoint = `sp_${String(this.txDepth)}`;
      this.txDepth += 1;
      this.db.exec(`SAVEPOINT ${savepoint}`);
      try {
        const value = fn();
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return value;
      } catch (error) {
        try {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        } catch {
          // Already rolled back.
        }
        throw error;
      } finally {
        this.txDepth -= 1;
      }
    }
    this.txDepth = 1;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Already rolled back.
      }
      throw error;
    } finally {
      this.txDepth = 0;
    }
  }

  close(): void {
    try {
      this.db.exec('PRAGMA optimize');
    } catch {
      // Ignore optimize failures on read-only or closing handles.
    }
    this.statements.clear();
    this.db.close();
  }
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Splits user/agent text into lowercase search words of two or more characters. */
export function searchWords(raw: string): string[] {
  return raw
    .trim()
    .toLowerCase()
    .split(/[\s/\\.,:;!?()[\]{}"'`~@#$%^&*+=|<>-]+/)
    .filter((word) => word.length >= 2);
}

/** One word as a safe prefix-matching FTS5 term. */
export function ftsPrefixTerm(word: string): string {
  return `"${word.replaceAll('"', '""')}"*`;
}

/** Formats user/agent text into an FTS5 MATCH expression that needs every word. */
export function buildFtsQuery(raw: string): string | null {
  const words = searchWords(raw).slice(0, 8);
  return words.length ? words.map(ftsPrefixTerm).join(' AND ') : null;
}
