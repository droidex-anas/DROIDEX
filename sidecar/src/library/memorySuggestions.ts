import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { MemoryEntry, MemorySuggestion } from '@droidex/protocol';
import { parseJson, type LibraryDatabase } from './libraryDatabase.js';
import type { LibraryMemory } from './LibraryMemory.js';
import { sameMemory } from './memoryWords.js';

export type Said = MemorySuggestion['said'][number];

interface SuggestionRow {
  id: string;
  change: MemorySuggestion['change'];
  text: string;
  workspace_key: string | null;
  target_id: string | null;
  said_json: string;
  offered: number;
  created_at: number;
}

export const LEARNED = 'Learned from your chats';
const MOST_HEARD = 40;

/**
 * Changes to memory that wait for the user's yes. A correction starts here
 * unseen, and is offered once the user has made it in a second chat.
 */
export class MemorySuggestions {
  constructor(
    private readonly store: LibraryDatabase,
    private readonly memory: LibraryMemory,
    private readonly changed: () => void,
  ) {}

  offered(): MemorySuggestion[] {
    return this.rows('offered = 1').flatMap((row) => {
      if (this.isStale(row)) return [];
      const target = row.target_id ? this.memory.find(row.target_id) : undefined;
      const was =
        row.change === 'add'
          ? this.memory.opposingRule(row.text, row.workspace_key)?.text
          : target?.text;
      return [
        {
          id: row.id,
          change: row.change,
          text: row.text,
          ...(row.change !== 'retire' && was ? { was } : {}),
          ...(row.workspace_key ? { workspaceLabel: basename(row.workspace_key) } : {}),
          said: parseJson<Said[]>(row.said_json, []),
          createdAt: row.created_at,
        },
      ];
    });
  }

  /** Every correction heard in a workspace or everywhere, offered or not. */
  heard(workspaceKey: string | null): { id: string; text: string }[] {
    return this.rows("change = 'add' AND (workspace_key IS NULL OR workspace_key = ?)", [
      workspaceKey,
    ]);
  }

  /** Returns whether this made it a suggestion: the second chat it was heard in does. */
  hear(text: string, workspaceKey: string | null, said: Said, sameAs?: string): boolean {
    const known = this.heard(workspaceKey).find(
      ({ id, text: past }) => (sameAs ? id.startsWith(sameAs) : false) || sameMemory(past, text),
    );
    if (!known) {
      this.insert({ change: 'add', text, workspaceKey, said, offered: false });
      this.forgetOldest();
      return false;
    }
    const row = this.rows('id = ?', [known.id])[0];
    const chats = parseJson<Said[]>(row.said_json, []);
    if (row.offered || chats.some(({ appSessionId }) => appSessionId === said.appSessionId))
      return false;
    this.store.db
      .prepare('UPDATE memory_suggestions SET said_json = ?, offered = 1 WHERE id = ?')
      .run(JSON.stringify([...chats, said]), row.id);
    return true;
  }

  /** Asks whether to keep something new that the user's words leave in doubt. */
  offerNew(text: string, workspaceKey: string | null, said: Said): boolean {
    const known = this.heard(workspaceKey).find(({ text: past }) => sameMemory(past, text));
    const row = known && this.rows('id = ?', [known.id])[0];
    if (row?.offered) return false;
    if (row) this.store.db.prepare('DELETE FROM memory_suggestions WHERE id = ?').run(row.id);
    this.insert({ change: 'add', text, workspaceKey, said, offered: true });
    return true;
  }

  /** Asks to change an entry the user wrote, to turn one around or to retire one. A newer ask about it takes the older one's place. */
  offerChange(change: 'correct' | 'retire', entry: MemoryEntry, text: string, said: Said): void {
    this.store.db.prepare('DELETE FROM memory_suggestions WHERE target_id = ?').run(entry.id);
    const workspaceKey = entry.scope === 'workspace' ? (entry.workspaceKey ?? null) : null;
    this.insert({ change, text, workspaceKey, targetId: entry.id, said, offered: true });
  }

  answer(id: string, accept: boolean): void {
    const row = this.rows('id = ? AND offered = 1', [id]).at(0);
    if (!row || this.isStale(row)) throw new Error('That suggestion is no longer there.');
    this.store.db.prepare('DELETE FROM memory_suggestions WHERE id = ?').run(id);
    if (accept) this.apply(row);
    else if (row.change === 'retire')
      this.memory.refusals.add('retired', row.text, row.workspace_key);
    else
      for (const text of [row.text, ...parseJson<Said[]>(row.said_json, []).map((s) => s.quote)])
        this.memory.refusals.add('added', text, row.workspace_key);
    this.changed();
  }

  // The entry it is about was edited, moved or removed since, so the offer says what is not so.
  private isStale(row: SuggestionRow): boolean {
    if (!row.target_id) return false;
    const target = this.memory.find(row.target_id);
    return target?.status !== 'active' || target.updatedAt > row.created_at;
  }

  private apply(row: SuggestionRow): void {
    const said = parseJson<Said[]>(row.said_json, []).at(-1);
    const source = {
      sourceLabel: LEARNED,
      sourceSessionId: said?.appSessionId,
    };
    const quote = said?.quote ?? '';
    if (row.change === 'add')
      this.memory.remember({
        scope: row.workspace_key ? 'workspace' : 'preference',
        kind: 'rule',
        text: row.text,
        workspaceKey: row.workspace_key ?? undefined,
        sourceKind: 'agent',
        sourceQuote: quote,
        ...source,
      });
    else if (row.change === 'correct')
      this.memory.revise({ id: row.target_id ?? '', text: row.text, reason: quote, ...source });
    else this.memory.retire(row.target_id ?? '', { label: LEARNED, reason: quote });
  }

  private rows(where: string, params: (string | null)[] = []): SuggestionRow[] {
    return this.store.db
      .prepare(`SELECT * FROM memory_suggestions WHERE ${where} ORDER BY created_at DESC`)
      .all(...params) as unknown as SuggestionRow[];
  }

  private insert(suggestion: {
    change: MemorySuggestion['change'];
    text: string;
    workspaceKey: string | null;
    targetId?: string;
    said: Said;
    offered: boolean;
  }): void {
    this.store.db
      .prepare(
        `INSERT INTO memory_suggestions
           (id, change, text, workspace_key, target_id, said_json, offered, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        suggestion.change,
        suggestion.text,
        suggestion.workspaceKey,
        suggestion.targetId ?? null,
        JSON.stringify([suggestion.said]),
        suggestion.offered ? 1 : 0,
        Date.now(),
      );
  }

  private forgetOldest(): void {
    this.store.db
      .prepare(
        `DELETE FROM memory_suggestions WHERE offered = 0 AND id NOT IN
           (SELECT id FROM memory_suggestions WHERE offered = 0 ORDER BY created_at DESC LIMIT ?)`,
      )
      .run(MOST_HEARD);
  }
}
