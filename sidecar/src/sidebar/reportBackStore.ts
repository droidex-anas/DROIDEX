import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { droidexHistoryDir } from '../droidexPaths.js';

export function reportBackPath(): string {
  return join(droidexHistoryDir(), 'report-back.sqlite');
}

/** A completed turn waiting to reach the chat that started it. */
export interface StoredReport {
  /** Row id: the inbox's order, and what a delivery removes, so a newer report survives it. */
  id: number;
  /** The chat that finished the turn. */
  source: string;
  outcome: 'finished' | 'failed';
  text: string;
  /** The user had also written in the source chat when the turn ended. */
  coPiloted: boolean;
}

/**
 * Each starter's undelivered chat reports, kept beside the history index so a
 * restart delivers what the last run could not. One row per source chat: a
 * newer report from it replaces the older one and goes last.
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
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS report_inbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          parent_id TEXT NOT NULL,
          source_ref TEXT NOT NULL,
          outcome TEXT NOT NULL CHECK (outcome IN ('finished', 'failed')),
          payload TEXT NOT NULL,
          co_piloted INTEGER NOT NULL CHECK (co_piloted IN (0, 1)),
          created_at INTEGER NOT NULL,
          UNIQUE (parent_id, source_ref)
        )
      `);
      this.statements = prepare(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /** Queues the report, replacing the source's older one; returns its row id. */
  put(parent: string, report: Omit<StoredReport, 'id'>): number {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.statements.replace.run(parent, report.source);
      const { lastInsertRowid } = this.statements.insert.run(
        parent,
        report.source,
        report.outcome,
        report.text,
        report.coPiloted ? 1 : 0,
        Date.now(),
      );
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

  /** Forgets every report to this chat and from it. */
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
      `INSERT INTO report_inbox (parent_id, source_ref, outcome, payload, co_piloted, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ),
    pending: db.prepare(
      'SELECT id, source_ref, outcome, payload, co_piloted FROM report_inbox WHERE parent_id = ? ORDER BY id',
    ),
    hasPending: db.prepare('SELECT 1 FROM report_inbox WHERE parent_id = ? LIMIT 1'),
    has: db.prepare('SELECT 1 FROM report_inbox WHERE id = ?'),
    parents: db.prepare('SELECT DISTINCT parent_id FROM report_inbox'),
    remove: db.prepare('DELETE FROM report_inbox WHERE id = ?'),
    drop: db.prepare('DELETE FROM report_inbox WHERE parent_id = ? OR source_ref = ?'),
  };
}

function storedReport(row: Record<string, unknown>): StoredReport {
  const { id, source_ref: source, outcome, payload: text, co_piloted: coPiloted } = row;
  if (
    typeof id !== 'number' ||
    typeof source !== 'string' ||
    (outcome !== 'finished' && outcome !== 'failed') ||
    typeof text !== 'string' ||
    (coPiloted !== 0 && coPiloted !== 1)
  )
    throw new Error('Stored chat report is invalid.');
  return { id, source, outcome, text, coPiloted: coPiloted === 1 };
}
