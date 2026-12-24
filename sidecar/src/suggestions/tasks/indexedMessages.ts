import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { decodeSearchAuthor, decodeSearchText } from '../../historySearchSchema.js';
import { numberValue } from '../../values.js';

/** A message in the search index, whose text has lost its line breaks. */
export interface IndexedMessage {
  offset: number;
  eventIndex: number;
  author: 'user' | 'agent';
  ts: number;
  text: string;
}

/** The messages the search index holds, one stored transcript at a time. */
export class IndexedMessages {
  private readonly rows: StatementSync;

  constructor(db: DatabaseSync) {
    this.rows = db.prepare(`
      SELECT r.source_offset, r.event_index, r.author, r.ts, r.text
      FROM history_search_rows AS r
      JOIN history_search_state AS s ON s.provider_id = r.provider_id
      WHERE s.provider_session_id = ? AND r.ts > ?
      ORDER BY r.source_offset, r.event_index
    `);
  }

  first(providerSessionId: string): IndexedMessage | undefined {
    for (const message of this.of(providerSessionId, 0)) return message;
    return undefined;
  }

  *of(providerSessionId: string, after: number): Generator<IndexedMessage> {
    for (const row of this.rows.iterate(providerSessionId, after)) {
      const author = decodeSearchAuthor(row.author);
      const text = decodeSearchText(row.text);
      if (!author || text === undefined) continue;
      yield {
        offset: numberValue(row.source_offset) ?? 0,
        eventIndex: numberValue(row.event_index) ?? 0,
        author: author === 'user' ? 'user' : 'agent',
        ts: numberValue(row.ts) ?? 0,
        text,
      };
    }
  }
}
