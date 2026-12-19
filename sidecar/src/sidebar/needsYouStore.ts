import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { NeedsYouAsk } from '@droidex/protocol';
import { z } from 'zod';
import { droidexHistoryDir } from '../droidexPaths.js';

export function needsYouPath(): string {
  return join(droidexHistoryDir(), 'needs-you.sqlite');
}

/** An approval or question a chat started by another chat waits on the user for. */
export interface StoredNeedsYou {
  id: number;
  parent: string;
  source: string;
  /** The request the asking turn waits on; it means nothing to a later run. */
  requestId: string;
  ask: NeedsYouAsk;
  createdAt: number;
}

const askSchema: z.ZodType<NeedsYouAsk> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('approval'),
    title: z.string(),
    detail: z.string(),
    diff: z.string().optional(),
  }),
  z.object({
    kind: z.literal('question'),
    questions: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        question: z.string(),
        header: z.string().optional(),
        options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
        multiSelect: z.boolean().optional(),
      }),
    ),
  }),
]);

/**
 * What child chats wait on the user for, kept beside the history index so a
 * restart still shows it. Rows are few: each is one open request.
 */
export class NeedsYouStore {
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
        CREATE TABLE IF NOT EXISTS needs_you (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          parent_id TEXT NOT NULL,
          source_ref TEXT NOT NULL,
          request_id TEXT NOT NULL,
          ask TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `);
      this.statements = prepare(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /** Stores an item, under its own id when it is put back; an ask a later run could not read is refused. */
  put(item: Omit<StoredNeedsYou, 'id'> & { id?: number }): number {
    if (!askSchema.safeParse(item.ask).success)
      throw new Error(`a ${item.ask.kind} from ${item.source} is not in a form it can keep.`);
    const { lastInsertRowid } = this.statements.insert.run(
      item.id ?? null,
      item.parent,
      item.source,
      item.requestId,
      JSON.stringify(item.ask),
      item.createdAt,
    );
    return Number(lastInsertRowid);
  }

  /** Every item, oldest first. A row whose ask cannot be read still holds its chat, with nothing to answer here. */
  all(): StoredNeedsYou[] {
    return this.statements.all.all().flatMap(storedItem);
  }

  remove(id: number): void {
    this.statements.remove.run(id);
  }

  close(): void {
    this.db.close();
  }
}

function prepare(db: DatabaseSync) {
  return {
    insert: db.prepare(
      `INSERT INTO needs_you (id, parent_id, source_ref, request_id, ask, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ),
    all: db.prepare(
      'SELECT id, parent_id, source_ref, request_id, ask, created_at FROM needs_you ORDER BY id',
    ),
    remove: db.prepare('DELETE FROM needs_you WHERE id = ?'),
  };
}

function storedItem(row: Record<string, unknown>): StoredNeedsYou[] {
  const {
    id,
    parent_id: parent,
    source_ref: source,
    request_id: requestId,
    ask,
    created_at: createdAt,
  } = row;
  if (
    typeof id !== 'number' ||
    typeof parent !== 'string' ||
    typeof source !== 'string' ||
    typeof requestId !== 'string' ||
    typeof createdAt !== 'number'
  ) {
    console.warn(`Needs You skipped an unreadable item: ${String(id)}`);
    return [];
  }
  return [{ id, parent, source, requestId, ask: readAsk(ask), createdAt }];
}

function readAsk(ask: unknown): NeedsYouAsk {
  try {
    return askSchema.parse(JSON.parse(String(ask)));
  } catch {
    return { kind: 'question', questions: [] };
  }
}
