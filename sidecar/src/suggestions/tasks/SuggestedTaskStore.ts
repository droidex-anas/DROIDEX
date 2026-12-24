import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { HiddenTask, SuggestedTaskChoice } from '@droidex/protocol';
import { droidexUserDataDir } from '../../droidexPaths.js';
import type { OpenTask } from './reconcileTasks.js';
import { sameTask } from './taskWords.js';

// Each entry takes the file one version further. Only ever add to the end:
// the choices in it are the user's and cannot be worked out again.
const MIGRATIONS = [
  `
  CREATE TABLE task_choices (
    workspace TEXT NOT NULL,
    key TEXT NOT NULL,
    terms TEXT NOT NULL,
    title TEXT NOT NULL,
    choice TEXT NOT NULL,
    until INTEGER,
    made_at INTEGER NOT NULL,
    PRIMARY KEY (workspace, key)
  );
  CREATE TABLE open_tasks (
    workspace TEXT PRIMARY KEY,
    tasks TEXT NOT NULL
  );
  `,
];

/**
 * What the user chose about suggested tasks, kept apart from the search index
 * so rebuilding that one loses none of it, and the tasks each workspace had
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

  forgetOpenTasks(workspace: string): void {
    this.db.prepare('DELETE FROM open_tasks WHERE workspace = ?').run(workspace);
  }

  hide(
    workspace: string,
    task: Pick<OpenTask, 'key' | 'terms' | 'title'>,
    choice: SuggestedTaskChoice,
    until: number | null,
  ): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO task_choices (workspace, key, terms, title, choice, until, made_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(workspace, task.key, JSON.stringify(task.terms), task.title, choice, until, Date.now());
  }

  restore(workspace: string, key: string): void {
    this.db.prepare('DELETE FROM task_choices WHERE workspace = ? AND key = ?').run(workspace, key);
  }

  /** Whether the user put this away, in these words or close to them. */
  hiddenIn(workspace: string, now: number): (task: OpenTask) => boolean {
    const choices = this.db
      .prepare(
        'SELECT key, terms FROM task_choices WHERE workspace = ? AND (until IS NULL OR until > ?)',
      )
      .all(workspace, now)
      .map((row) => ({ key: row.key, terms: JSON.parse(String(row.terms)) as string[] }));
    return (task) =>
      choices.some(({ key, terms }) => key === task.key || sameTask(terms, task.terms));
  }

  hiddenTasks(now: number): HiddenTask[] {
    return this.db
      .prepare(
        `SELECT workspace, key, title, choice FROM task_choices
         WHERE until IS NULL OR until > ? ORDER BY made_at DESC`,
      )
      .all(now)
      .map((row) => ({
        workspace: String(row.workspace),
        key: String(row.key),
        title: String(row.title),
        choice: row.choice as SuggestedTaskChoice,
      }));
  }

  clear(): void {
    this.db.exec('DELETE FROM task_choices; DELETE FROM open_tasks;');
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
