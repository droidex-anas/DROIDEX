import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { droidexHistoryDir } from '../droidexPaths.js';

export function reportBackPath(): string {
  return join(droidexHistoryDir(), 'report-back.sqlite');
}

/** How long an unclaimed waiting report stays before it is pruned. */
export const WAITING_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** A completed turn waiting to reach the chat that started it. */
export interface StoredReport {
  /** Row id: the inbox's order, and what a delivery removes, so a newer report survives it. */
  id: number;
  /** The chat that finished the turn. */
  source: string;
  /** What this chat was asked when the turn answers that, and not a chat it was started by. */
  ask?: string;
  outcome: 'finished' | 'failed' | 'stopped';
  text: string;
  /** The user had also written in the source chat when the turn ended. */
  coPiloted: boolean;
  /** Non-waking teammate ask: 1 before shown to the user, 2 once shown and waiting for handover. */
  quiet?: 1 | 2;
}

/**
 * Each starter's undelivered chat reports, kept beside the history index so a
 * restart delivers what the last run could not. One row per source chat, and one
 * per ask: a newer report replaces the older one and goes last.
 */
export class ReportBackStore {
  private readonly db: DatabaseSync;
  private readonly statements: ReturnType<typeof prepare>;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    try {
      chmodSync(path, 0o600);
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA synchronous = NORMAL');
      this.db.exec('PRAGMA busy_timeout = 5000');
      this.db.exec(reportInboxTable('report_inbox', true));
      migrateOutcomeCheck(this.db);
      this.statements = prepare(this.db);
      this.statements.pruneExpired.run(Date.now() - WAITING_TTL_MS);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /** Queues the report, replacing the source's older one; returns its row id. */
  put(parent: string, report: Omit<StoredReport, 'id'>): number {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const ref = sourceRef(report);
      const now = Date.now();
      this.statements.replace.run(parent, ref);
      const { lastInsertRowid } = this.statements.insert.run(
        parent,
        ref,
        report.outcome,
        report.text,
        report.coPiloted ? 1 : 0,
        now,
        report.quiet ?? null,
      );
      if (report.quiet !== undefined || report.outcome === 'stopped')
        this.statements.pruneExpired.run(now - WAITING_TTL_MS);
      this.db.exec('COMMIT');
      return Number(lastInsertRowid);
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // SQLite already rolled back after a disk or corruption error; keep that error.
      }
      throw error;
    }
  }

  /** Marks a non-waking answer as already shown in the chat transcript. */
  markShown(id: number): void {
    this.statements.markShown.run(id);
  }

  /** The starter's reports, oldest first. */
  pending(parent: string): StoredReport[] {
    return this.statements.pending.all(parent).map(storedReport);
  }

  hasPending(parent: string): boolean {
    return !!this.statements.hasPending.get(parent);
  }

  has(id: number): boolean {
    return !!this.statements.has.get(id);
  }

  /** Every starter with a report waiting. */
  parents(): string[] {
    return this.statements.parents.all().map(({ parent_id: parent }) => {
      if (typeof parent !== 'string') throw new Error('Stored chat report is invalid.');
      return parent;
    });
  }

  remove(id: number): void {
    this.statements.remove.run(id);
  }

  removeAsk(parent: string, source: string, ask: string): void {
    this.statements.replace.run(parent, sourceRef({ source, ask }));
  }

  /** Forgets every report to this chat and from it, but not what it answered an ask. */
  drop(id: string): void {
    this.statements.drop.run(id, id);
  }

  close(): void {
    this.db.close();
  }
}

// hasPending runs on every chat summary update, so statements compile once.
function prepare(db: DatabaseSync) {
  return {
    replace: db.prepare('DELETE FROM report_inbox WHERE parent_id = ? AND source_ref = ?'),
    insert: db.prepare(
      `INSERT INTO report_inbox (parent_id, source_ref, outcome, payload, co_piloted, created_at, quiet)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ),
    markShown: db.prepare('UPDATE report_inbox SET quiet = 2 WHERE id = ? AND quiet = 1'),
    pruneExpired: db.prepare(
      "DELETE FROM report_inbox WHERE (quiet IS NOT NULL OR outcome = 'stopped') AND created_at < ?",
    ),
    pending: db.prepare(
      'SELECT id, source_ref, outcome, payload, co_piloted, quiet FROM report_inbox WHERE parent_id = ? ORDER BY id',
    ),
    hasPending: db.prepare('SELECT 1 FROM report_inbox WHERE parent_id = ? LIMIT 1'),
    has: db.prepare('SELECT 1 FROM report_inbox WHERE id = ?'),
    parents: db.prepare('SELECT DISTINCT parent_id FROM report_inbox'),
    remove: db.prepare('DELETE FROM report_inbox WHERE id = ?'),
    drop: db.prepare('DELETE FROM report_inbox WHERE parent_id = ? OR source_ref = ?'),
  };
}

// No chat id holds a `#`, so the installed table keeps its one key per source.
const sourceRef = ({ source, ask }: Pick<StoredReport, 'source' | 'ask'>) =>
  ask === undefined ? source : `${source}#${ask}`;

function reportInboxTable(name: string, ifNotExists = false): string {
  return `
    CREATE TABLE ${ifNotExists ? 'IF NOT EXISTS ' : ''}${name} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id TEXT NOT NULL,
      source_ref TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('finished', 'failed', 'stopped')),
      payload TEXT NOT NULL,
      co_piloted INTEGER NOT NULL CHECK (co_piloted IN (0, 1)),
      created_at INTEGER NOT NULL,
      quiet INTEGER,
      UNIQUE (parent_id, source_ref)
    )
  `;
}

/** Upgrades an existing report_inbox table whose CHECK predates the 'stopped' outcome. */
function migrateOutcomeCheck(db: DatabaseSync): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'report_inbox'")
    .get();
  const sql = row && typeof row.sql === 'string' ? row.sql : '';
  if (!sql || sql.includes("'stopped'")) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      ${reportInboxTable('report_inbox_next')};
      INSERT INTO report_inbox_next (id, parent_id, source_ref, outcome, payload, co_piloted, created_at)
      SELECT id, parent_id, source_ref, outcome, payload, co_piloted, created_at FROM report_inbox;
      DROP TABLE report_inbox;
      ALTER TABLE report_inbox_next RENAME TO report_inbox;
    `);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Keep the original migration error.
    }
    throw error;
  }
}

function storedReport(row: Record<string, unknown>): StoredReport {
  const { id, source_ref: ref, outcome, payload: text, co_piloted: coPiloted, quiet } = row;
  if (
    typeof id !== 'number' ||
    typeof ref !== 'string' ||
    (outcome !== 'finished' && outcome !== 'failed' && outcome !== 'stopped') ||
    typeof text !== 'string' ||
    (coPiloted !== 0 && coPiloted !== 1) ||
    (quiet !== null && quiet !== undefined && quiet !== 1 && quiet !== 2)
  )
    throw new Error('Stored chat report is invalid.');
  const [source, ...ask] = ref.split('#');
  return {
    id,
    source,
    ...(ask.length > 0 ? { ask: ask[0] } : {}),
    outcome,
    text,
    coPiloted: coPiloted === 1,
    ...(quiet === 1 || quiet === 2 ? { quiet } : {}),
  };
}
