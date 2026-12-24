import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { HiddenTask } from '@droidex/protocol';
import { droidexUserDataDir } from '../../droidexPaths.js';
import type { OpenTask } from './reconcileTasks.js';
import { sameTask } from './taskWords.js';

// Each entry takes the file one version further. Only ever add to the end:
// what the user hid is theirs and cannot be worked out again.
const MIGRATIONS = [
  `
  CREATE TABLE hidden_tasks (
    workspace TEXT NOT NULL,
    key TEXT NOT NULL,
    terms TEXT NOT NULL,
    title TEXT NOT NULL,
    hidden_at INTEGER NOT NULL,
    PRIMARY KEY (workspace, key)
  );
  CREATE TABLE open_tasks (
    workspace TEXT PRIMARY KEY,
    tasks TEXT NOT NULL
  );
  `,
];

/**
 * The suggested tasks the user hid, kept apart from the search index so
 * rebuilding that one loses none of them, and the tasks each workspace had
 * when it was last read, so a new chat shows them at once.
 */
export class SuggestedTaskStore {
  private readonly db: DatabaseSync;

  constructor(path = join(droidexUserDataDir(), 'suggested-tasks.sqlite')) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    try {
      chmodSync(path, 0o600);
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA synchronous = NORMAL');
      this.db.exec('PRAGMA busy_timeout = 5000');
      this.migrate();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  openTasks(workspace: string): OpenTask[] {
    const row = this.db.prepare('SELECT tasks FROM open_tasks WHERE workspace = ?').get(workspace);
    return row ? (JSON.parse(String(row.tasks)) as OpenTask[]) : [];
  }

  saveOpenTasks(workspace: string, tasks: readonly OpenTask[]): void {
    this.db
      .prepare('INSERT OR REPLACE INTO open_tasks (workspace, tasks) VALUES (?, ?)')
      .run(workspace, JSON.stringify(tasks));
  }

  forgetOpenTasks(): void {
    this.db.exec('DELETE FROM open_tasks');
  }

  hide(workspace: string, { key, terms, title }: Pick<OpenTask, 'key' | 'terms' | 'title'>): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO hidden_tasks (workspace, key, terms, title, hidden_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(workspace, key, JSON.stringify(terms), title, Date.now());
  }

  restore(workspace: string, key: string): void {
    this.db.prepare('DELETE FROM hidden_tasks WHERE workspace = ? AND key = ?').run(workspace, key);
  }

  /** Whether the user hid this, in these words or close to them. */
  hiddenIn(workspace: string): (task: OpenTask) => boolean {
    const hidden = this.db
      .prepare('SELECT key, terms FROM hidden_tasks WHERE workspace = ?')
      .all(workspace)
      .map((row) => ({ key: row.key, terms: JSON.parse(String(row.terms)) as string[] }));
    return (task) =>
      hidden.some(({ key, terms }) => key === task.key || sameTask(terms, task.terms));
  }

  hiddenTasks(): HiddenTask[] {
    return this.db
      .prepare('SELECT workspace, key, title FROM hidden_tasks ORDER BY hidden_at DESC')
      .all()
      .map((row) => ({
        workspace: String(row.workspace),
        key: String(row.key),
        title: String(row.title),
      }));
  }

  forgetHidden(): void {
    this.db.exec('DELETE FROM hidden_tasks');
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    for (const [index, statements] of MIGRATIONS.entries()) {
      if (index < version) continue;
      this.db.exec(`BEGIN; ${statements} PRAGMA user_version = ${String(index + 1)}; COMMIT;`);
    }
  }
}
