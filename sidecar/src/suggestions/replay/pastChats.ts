import { closeSync, openSync, readSync } from 'node:fs';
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
  transcripts: PastTranscript[];
}

export interface PastTranscript {
  entry: SearchableSessionFileEntry;
  /** In the order they were written. */
  messages: IndexedMessage[];
  /** When it began. A fork opens with copies of messages from before it did. */
  beganAt: number;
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
  const index = new IndexedMessages(db);
  const seen = new Set<string>();
  const chats = new Map<string, PastChat>();
  const rows = db
    .prepare(
      `
      SELECT f.provider_session_id, f.path, f.birthtime_ms, f.mtime_ms, f.size_bytes,
        f.summary_json ->> '$.summary' AS summary, a.app_session_id, a.title, a.cwd,
        EXISTS (SELECT 1 FROM sessions.settings
          WHERE scope IN (? || a.app_session_id, ? || a.app_session_id, ? || a.app_session_id))
          AS is_for_others
      FROM search.session_file_cache AS f
      LEFT JOIN sessions.app_sessions AS a ON a.provider_session_id = f.provider_session_id
        OR f.provider_session_id IN (SELECT value FROM json_each(a.compacted_from_provider_session_ids))
      WHERE f.summary_json IS NOT NULL
      ORDER BY f.birthtime_ms
    `,
    )
    .all(SESSION_SETTINGS.projectTools, SESSION_SETTINGS.startedBy, SESSION_SETTINGS.startedByBot);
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
    const messages = [...index.of(providerSessionId, 0)];
    const isNew = ({ ts, text }: IndexedMessage) => !seen.has(`${String(ts)} ${text}`);
    const beganAt = messages.find(isNew)?.ts ?? Infinity;
    for (const { ts, text } of messages) seen.add(`${String(ts)} ${text}`);
    chat.transcripts.push({ entry, messages, beganAt });
  }
  return { db, chats: [...chats.values()] };
}

// A status note can come at any time and leaves nothing open.
const WRITTEN_AT = /^\{"type":"(?!status").*?"timestamp":"([^"]+)"/;

/**
 * Where the first line written at that moment or later starts. Plans and errors
 * are not in the index, so only the file says when they came.
 */
export function firstLineSince(
  { entry, messages }: PastTranscript,
  moment: number,
): number | undefined {
  if (entry.mtimeMs < moment) return undefined;
  const start = messages.findLast(({ ts }) => ts < moment)?.offset ?? 0;
  const next = messages.find(({ ts }) => ts >= moment)?.offset;
  const bytes = Buffer.alloc((next ?? entry.sizeBytes) - start);
  const file = openSync(entry.path, 'r');
  try {
    readSync(file, bytes, 0, bytes.length, start);
  } finally {
    closeSync(file);
  }
  let offset = start;
  for (const line of bytes.toString('utf8').split('\n')) {
    if (Date.parse(WRITTEN_AT.exec(line)?.[1] ?? '') >= moment) return offset;
    offset += Buffer.byteLength(line) + 1;
  }
  return next;
}
