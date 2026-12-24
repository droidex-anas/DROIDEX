import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { SessionSummary } from '@droidex/protocol';
import { SESSION_INDEX_FILENAME, SESSION_SEARCH_INDEX_FILENAME } from '../../history.js';
import type { SearchableSessionFileEntry } from '../../sessionFileCache.js';
import { SESSION_SETTINGS } from '../../historyWriteStatements.js';
import { numberValue, stringValue } from '../../values.js';
import { IndexedMessages, type IndexedMessage } from '../tasks/indexedMessages.js';
import { workspaceOf } from '../tasks/SuggestedTasks.js';

export interface PastChat {
  appSessionId: string;
  title: string;
  workspace: string;
  /** DROIDEX ran it for the user themselves, not for a Project or another chat. */
  isOwn: boolean;
  /** Its stored files, each with its messages in the order they were written. */
  transcripts: { entry: SearchableSessionFileEntry; messages: IndexedMessage[] }[];
}

export interface PastHistory {
  /** Empty and in memory, with the history attached to it for reading only. */
  db: DatabaseSync;
  chats: PastChat[];
}

/** Every chat the search index holds, in a way that cannot change any of it. */
export function openPastHistory(directory: string): PastHistory {
  const db = new DatabaseSync(':memory:');
  const attach = (file: string, name: string) => {
    db.prepare(`ATTACH ? AS ${name}`).run(`${pathToFileURL(join(directory, file)).href}?mode=ro`);
  };
  attach(SESSION_SEARCH_INDEX_FILENAME, 'search');
  attach(SESSION_INDEX_FILENAME, 'sessions');
  const messages = new IndexedMessages(db);
  const chats = new Map<string, PastChat>();
  const rows = db
    .prepare(
      `
      SELECT f.provider_session_id, f.path, f.birthtime_ms, f.mtime_ms, f.size_bytes,
        f.summary_json ->> '$.summary' AS summary, a.app_session_id, a.title, a.cwd,
        EXISTS (SELECT 1 FROM sessions.settings WHERE scope IN (? || a.app_session_id, ? || a.app_session_id))
          AS is_for_others
      FROM search.session_file_cache AS f
      LEFT JOIN sessions.app_sessions AS a ON a.provider_session_id = f.provider_session_id
        OR f.provider_session_id IN (SELECT value FROM json_each(a.compacted_from_provider_session_ids))
      WHERE f.summary_json IS NOT NULL
    `,
    )
    .all(SESSION_SETTINGS.projectTools, SESSION_SETTINGS.startedBy);
  for (const row of rows) {
    const providerSessionId = stringValue(row.provider_session_id);
    const path = stringValue(row.path);
    const stored = stringValue(row.summary);
    if (!providerSessionId || !path || !stored) continue;
    const summary = JSON.parse(stored) as SessionSummary;
    const cwd = stringValue(row.cwd) ?? summary.cwd;
    if (!cwd) continue;
    const owned = stringValue(row.app_session_id);
    const appSessionId = owned ?? providerSessionId;
    const chat = chats.get(appSessionId) ?? {
      appSessionId,
      title: stringValue(row.title) ?? summary.title,
      workspace: workspaceOf(cwd),
      isOwn: owned !== undefined && row.is_for_others === 0 && !summary.projectThread,
      transcripts: [],
    };
    chats.set(appSessionId, chat);
    const entry = {
      providerSessionId,
      path,
      birthtimeMs: numberValue(row.birthtime_ms) ?? 0,
      mtimeMs: numberValue(row.mtime_ms) ?? 0,
      sizeBytes: numberValue(row.size_bytes) ?? 0,
      summary,
    };
    chat.transcripts.push({ entry, messages: [...messages.of(providerSessionId, 0)] });
  }
  return { db, chats: [...chats.values()] };
}
