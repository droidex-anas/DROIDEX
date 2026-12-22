import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { prWatchSchema } from '@droidex/protocol/wire';
import { z } from 'zod';
import { errMsg } from '../errors.js';

/** A watch as it is saved: what the chats see, and what the watcher remembers. */
const storedPrWatchSchema = prWatchSchema.omit({ autoFix: true, lastError: true }).extend({
  /** GitHub's last fingerprint of the PR; the same one again means nothing changed. */
  probe: z.string().optional(),
  /** News the chats were already marked unread for; unset until the first read. */
  announced: z.array(z.string()).optional(),
  /** News a chat was already woken with. */
  handled: z.array(z.string()),
  autoFix: z
    .object({
      appSessionId: z.string().min(1),
      once: z.boolean(),
      maxWakes: z.number().int(),
      wakesUsed: z.number().int(),
      pausedReason: z.string().optional(),
      /** Turned on since the last read, which decides what is old news. */
      fresh: z.boolean(),
      /** The agent outside DROIDEX that turned it on, whose access it needs. */
      outsideClientId: z.string().min(1).optional(),
      /** The user turned it on themselves. */
      userManaged: z.boolean(),
    })
    .optional(),
});
export type StoredPrWatch = z.infer<typeof storedPrWatchSchema>;

/** Every watched pull request, one row each. */
export class PrWatchStore {
  private readonly db: DatabaseSync | undefined;

  constructor(directory: string) {
    const path = join(directory, 'pr-watches.sqlite');
    try {
      const db = new DatabaseSync(path);
      chmodSync(path, 0o600);
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec(
        'CREATE TABLE IF NOT EXISTS pr_watches (pr_url TEXT PRIMARY KEY, watch TEXT NOT NULL)',
      );
      this.db = db;
    } catch (error) {
      // A damaged file must not stop DROIDEX from starting, or be written over.
      console.error(`Cannot open the PR watches: ${errMsg(error)}`);
    }
  }

  load(): StoredPrWatch[] {
    if (!this.db) return [];
    return this.db
      .prepare('SELECT pr_url, watch FROM pr_watches')
      .all()
      .flatMap(({ pr_url: url, watch }) => {
        try {
          return [storedPrWatchSchema.parse(JSON.parse(String(watch)))];
        } catch (error) {
          console.error(`Cannot read the watch on ${String(url)}: ${errMsg(error)}`);
          return [];
        }
      });
  }

  save(watch: StoredPrWatch): void {
    this.opened()
      .prepare('INSERT OR REPLACE INTO pr_watches (pr_url, watch) VALUES (?, ?)')
      .run(watch.prUrl, JSON.stringify(watch));
  }

  delete(prUrl: string): void {
    this.opened().prepare('DELETE FROM pr_watches WHERE pr_url = ?').run(prUrl);
  }

  close(): void {
    this.db?.close();
  }

  private opened(): DatabaseSync {
    if (!this.db) throw new Error('DROIDEX cannot open its saved PR watches.');
    return this.db;
  }
}
