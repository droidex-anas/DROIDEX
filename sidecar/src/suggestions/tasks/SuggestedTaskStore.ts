import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BotTaskOutline, HiddenTask } from '@droidex/protocol';
import { droidexUserDataDir } from '../../droidexPaths.js';
import { taskKey, type OpenTask, type WrittenTask } from './reconcileTasks.js';
import { sameTask, wordsOf } from './taskWords.js';

// Each entry takes the file one version further. Only ever add to the end:
// what the user hid and what agents wrote cannot be worked out again.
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
  // What was found before came from agents' wording too, which is no longer read.
  `
  CREATE TABLE written_tasks (
    workspace TEXT NOT NULL,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    chat TEXT NOT NULL,
    ts INTEGER NOT NULL,
    PRIMARY KEY (workspace, key)
  );
  DELETE FROM open_tasks;
  `,
  `
  CREATE TABLE chats_opened_with_brief (chat TEXT PRIMARY KEY);
  `,
  // An idea of the user's is a task whose prompt is still empty.
  `
  ALTER TABLE written_tasks ADD COLUMN said TEXT;
  ALTER TABLE written_tasks ADD COLUMN said_at INTEGER;
  ALTER TABLE written_tasks ADD COLUMN days_passed_over INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE written_tasks ADD COLUMN passed_over_on TEXT;
  CREATE TABLE idea_readings (
    workspace TEXT PRIMARY KEY,
    finished_at INTEGER NOT NULL DEFAULT 0,
    read_to INTEGER NOT NULL DEFAULT 0
  );
  ALTER TABLE chats_opened_with_brief ADD COLUMN workspace TEXT;
  ALTER TABLE chats_opened_with_brief ADD COLUMN title TEXT;
  ALTER TABLE chats_opened_with_brief ADD COLUMN prompt TEXT;
  `,
  // Of the troubles found for Bot, the user passes on what is in them, not on the kind.
  `
  CREATE TABLE passed_on (
    workspace TEXT NOT NULL,
    key TEXT NOT NULL,
    item TEXT NOT NULL,
    title TEXT NOT NULL,
    passed_at INTEGER NOT NULL,
    PRIMARY KEY (workspace, key, item)
  );
  `,
  `
  ALTER TABLE written_tasks ADD COLUMN outline TEXT;
  `,
];

type Brief = Pick<WrittenTask, 'title' | 'prompt'>;

// Every word counts: "Add tests for pairing" and "Fix tests for pairing" are two briefs.
const briefKey = (title: string): string => taskKey([wordsOf(title).join(' ')]);

/**
 * The suggested tasks that were written, the ideas that wait and those the user hid, kept apart from the
 * search index so rebuilding that one loses none of them, and the tasks each
 * workspace had when it was last read, so a new chat shows them at once.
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

  /** Every one that something was found or written in. */
  workspaces(): string[] {
    return this.db
      .prepare('SELECT workspace FROM open_tasks UNION SELECT workspace FROM written_tasks')
      .all()
      .map(({ workspace }) => String(workspace));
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

  /** Newest first, ideas that wait to be written up included. */
  writtenTasks(workspace: string): WrittenTask[] {
    return this.db
      .prepare(
        `SELECT key, title, prompt, outline, chat, ts, said, said_at AS saidAt
         FROM written_tasks WHERE workspace = ? ORDER BY ts DESC`,
      )
      .all(workspace)
      .map((row) => ({
        ...(row as unknown as WrittenTask),
        outline: row.outline ? (JSON.parse(String(row.outline)) as BotTaskOutline) : null,
      }));
  }

  /** In place of a brief of the same name. */
  write(workspace: string, task: Omit<WrittenTask, 'key'>): void {
    const { title, prompt, outline, chat, ts, said, saidAt } = task;
    this.withdraw(workspace, title);
    this.db
      .prepare(
        `INSERT INTO written_tasks (workspace, key, title, prompt, outline, chat, ts, said, said_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        workspace,
        briefKey(title),
        title,
        prompt,
        outline && JSON.stringify(outline),
        chat,
        ts,
        said,
        saidAt,
      );
  }

  /** These ideas were on show when the user started something else. After `mostDays` such days they go. */
  passOver(workspace: string, keys: readonly string[], day: string, mostDays: number): void {
    const count = this.db.prepare(
      `UPDATE written_tasks SET days_passed_over = days_passed_over + 1, passed_over_on = ?
       WHERE workspace = ? AND key = ? AND said IS NOT NULL AND passed_over_on IS NOT ?`,
    );
    for (const key of keys) count.run(day, workspace, key, day);
    this.db.prepare('DELETE FROM written_tasks WHERE days_passed_over >= ?').run(mostDays);
  }

  /** Whether there was one by that name. */
  withdraw(workspace: string, title: string): boolean {
    const { changes } = this.db
      .prepare('DELETE FROM written_tasks WHERE workspace = ? AND key = ?')
      .run(workspace, briefKey(title));
    return Number(changes) > 0;
  }

  /**
   * The prompt that opened this chat is a brief, not the user's own words. Sent
   * again, the brief belongs to the new chat, and the earlier one has no say in it.
   */
  rememberSent(workspace: string, chat: string, { title, prompt }: Brief): void {
    this.db
      .prepare(
        `UPDATE chats_opened_with_brief SET title = NULL, prompt = NULL
         WHERE workspace = ? AND title = ?`,
      )
      .run(workspace, title);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO chats_opened_with_brief (chat, workspace, title, prompt)
         VALUES (?, ?, ?, ?)`,
      )
      .run(chat, workspace, title, prompt);
  }

  /** The briefs that were sent, by the chat that has each now. */
  sentBriefs(workspace: string): Map<string, Brief> {
    const rows = this.db
      .prepare(
        `SELECT chat, title, prompt FROM chats_opened_with_brief
         WHERE workspace = ? AND title IS NOT NULL`,
      )
      .all(workspace);
    return new Map(
      rows.map((row) => [
        String(row.chat),
        { title: String(row.title), prompt: String(row.prompt) },
      ]),
    );
  }

  chatsOpenedWithBrief(): Set<string> {
    const rows = this.db.prepare('SELECT chat FROM chats_opened_with_brief').all();
    return new Set(rows.map(({ chat }) => String(chat)));
  }

  /** Leaves a brief written after `asOf`, which takes the place of the one that was judged. */
  settle(workspace: string, keys: readonly string[], asOf = Date.now()): void {
    const remove = this.db.prepare(
      'DELETE FROM written_tasks WHERE workspace = ? AND key = ? AND ts <= ?',
    );
    for (const key of keys) remove.run(workspace, key, asOf);
  }

  /** When the reader last finished there, and up to when it has read. 0 for never. */
  ideaReading(workspace: string): { finishedAt: number; readTo: number } {
    const row = this.db
      .prepare('SELECT finished_at, read_to FROM idea_readings WHERE workspace = ?')
      .get(workspace);
    return { finishedAt: Number(row?.finished_at ?? 0), readTo: Number(row?.read_to ?? 0) };
  }

  saveIdeaReading(workspace: string, change: { finishedAt?: number; readTo?: number }): void {
    const { finishedAt, readTo } = { ...this.ideaReading(workspace), ...change };
    this.db
      .prepare(
        'INSERT OR REPLACE INTO idea_readings (workspace, finished_at, read_to) VALUES (?, ?, ?)',
      )
      .run(workspace, finishedAt, readTo);
  }

  forgetWritten(): void {
    this.db.exec('DELETE FROM written_tasks');
    this.db.exec('UPDATE chats_opened_with_brief SET title = NULL, prompt = NULL');
  }

  hide(workspace: string, { key, terms, title }: Pick<OpenTask, 'key' | 'terms' | 'title'>): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO hidden_tasks (workspace, key, terms, title, hidden_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(workspace, key, JSON.stringify(terms), title, Date.now());
  }

  /** Of what was found for Bot, only what the user passed on last. */
  restore(workspace: string, key: string): void {
    this.db.prepare('DELETE FROM hidden_tasks WHERE workspace = ? AND key = ?').run(workspace, key);
    this.db
      .prepare(
        `DELETE FROM passed_on WHERE workspace = ?1 AND key = ?2 AND passed_at =
         (SELECT max(passed_at) FROM passed_on WHERE workspace = ?1 AND key = ?2)`,
      )
      .run(workspace, key);
  }

  /** Whether the user hid this, in these words or close to them. */
  hiddenIn(workspace: string): (task: Pick<OpenTask, 'key' | 'terms'>) => boolean {
    const hidden = this.db
      .prepare('SELECT key, terms FROM hidden_tasks WHERE workspace = ?')
      .all(workspace)
      .map((row) => ({ key: row.key, terms: JSON.parse(String(row.terms)) as string[] }));
    return (task) =>
      hidden.some(({ key, terms }) => key === task.key || sameTask(terms, task.terms));
  }

  /** What the user passed on of one of the troubles found for Bot, such as each pull request. */
  passedOn(workspace: string, key: string): Set<string> {
    const rows = this.db
      .prepare('SELECT item FROM passed_on WHERE workspace = ? AND key = ?')
      .all(workspace, key);
    return new Set(rows.map(({ item }) => String(item)));
  }

  passOn(workspace: string, { key, title }: Pick<HiddenTask, 'key' | 'title'>, items: string[]) {
    const insert = this.db.prepare(
      'INSERT OR REPLACE INTO passed_on (workspace, key, item, title, passed_at) VALUES (?, ?, ?, ?, ?)',
    );
    const now = Date.now();
    for (const item of items) insert.run(workspace, key, item, title, now);
  }

  /** Forgets that the user passed on what is no longer in this trouble, so it may come up again. */
  dropSettled(workspace: string, key: string, standing: readonly string[]): void {
    const drop = this.db.prepare(
      'DELETE FROM passed_on WHERE workspace = ? AND key = ? AND item = ?',
    );
    for (const item of this.passedOn(workspace, key))
      if (!standing.includes(item)) drop.run(workspace, key, item);
  }

  hiddenTasks(): HiddenTask[] {
    return this.db
      .prepare(
        `SELECT workspace, key, title, hidden_at FROM hidden_tasks
         UNION ALL
         SELECT workspace, key, title, max(passed_at) FROM passed_on GROUP BY workspace, key
         ORDER BY hidden_at DESC`,
      )
      .all()
      .map((row) => ({
        workspace: String(row.workspace),
        key: String(row.key),
        title: String(row.title),
      }));
  }

  forgetHidden(): void {
    this.db.exec('DELETE FROM hidden_tasks; DELETE FROM passed_on;');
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
