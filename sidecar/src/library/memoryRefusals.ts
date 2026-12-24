import { randomUUID } from 'node:crypto';
import type { LibraryDatabase } from './libraryDatabase.js';
import { sameMemory } from './memoryWords.js';

type Refused =
  /** An entry the user undid, deleted or turned down. */
  | 'added'
  /** A retirement the user undid or turned down: the entry stays. */
  | 'retired';

/** What the user said no to. An agent does not do it again unless they ask for it. */
export class MemoryRefusals {
  constructor(private readonly store: LibraryDatabase) {}

  add(refused: Refused, text: string, workspaceKey: string | null): void {
    this.store.db
      .prepare(
        `INSERT INTO memory_refusals (id, refused, text, workspace_key, refused_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), refused, text, workspaceKey, Date.now());
  }

  /** One refused everywhere counts in every workspace. */
  has(refused: Refused, text: string, workspaceKey: string | null): boolean {
    return this.texts(refused, workspaceKey).some((past) => sameMemory(past, text));
  }

  /** Newest first. */
  texts(refused: Refused, workspaceKey: string | null): string[] {
    const rows = this.store.db
      .prepare(
        `SELECT text FROM memory_refusals
         WHERE refused = ? AND (workspace_key IS NULL OR workspace_key = ?)
         ORDER BY refused_at DESC`,
      )
      .all(refused, workspaceKey) as unknown as { text: string }[];
    return rows.map(({ text }) => text);
  }
}
