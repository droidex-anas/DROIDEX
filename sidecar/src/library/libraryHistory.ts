import { statSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import type { SessionSummary } from '@droidex/protocol';
import { resolveSessionChain, sessionFilePath } from '../history.js';
import { SessionTranscriptReader } from '../sessionTranscript.js';
import type { LibraryService } from './LibraryService.js';
import { RECENT_FILES_MS, SessionFiles } from './libraryCapture.js';

interface SessionSource {
  appSessionIds(): string[];
  sessionSummary(id: string): SessionSummary | undefined;
}

export async function captureRecentHistory(
  library: LibraryService,
  sessions: SessionSource,
  projectFor: (id: string) => { id: string; title: string } | undefined,
  stopped: () => boolean,
) {
  const since = Date.now() - RECENT_FILES_MS;
  const recent: SessionSummary[] = [];
  if (stopped()) return 0;
  for (const id of sessions.appSessionIds()) {
    const session = sessions.sessionSummary(id);
    if (session?.role === 'primary' && session.appSessionId === id && session.updatedAt >= since)
      recent.push(session);
  }

  let added = 0;
  for (const summary of recent.sort((a, b) => b.updatedAt - a.updatedAt)) {
    await setImmediate();
    if (stopped()) break;
    const { appSessionId, providerSessionId } = summary;
    for (const segment of resolveSessionChain(
      appSessionId,
      providerSessionId ?? appSessionId,
    ).reverse()) {
      const path = sessionFilePath(segment);
      if (!path) continue;
      const current = () => {
        if (stopped()) return false;
        const session = sessions.sessionSummary(appSessionId);
        return (
          session?.appSessionId === appSessionId &&
          session.providerSessionId === providerSessionId &&
          session.cwd === summary.cwd &&
          sessionFilePath(segment) === path
        );
      };
      try {
        added += await captureTranscript(
          library,
          summary,
          segment,
          path,
          projectFor(appSessionId),
          since,
          current,
        );
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          (error.code === 'ENOENT' || error.code === 'EACCES')
        )
          continue;
        throw error;
      }
      if (stopped()) return added;
    }
  }
  return added;
}

export async function captureTranscript(
  library: LibraryService,
  summary: SessionSummary,
  segment: string,
  path: string,
  project: { id: string; title: string } | undefined,
  since: number,
  current: () => boolean,
): Promise<number> {
  const stat = statSync(path);
  if (!stat.isFile() || stat.mtimeMs < since) return 0;
  const key = `capture:transcript:${summary.appSessionId}:${segment}`;
  // v3 reads which chat sent each upload, so earlier chats are read once more.
  const stamp = `v3:${String(stat.size)}:${String(stat.mtimeMs)}`;
  if (library.metaValue(key) === stamp) return 0;

  const reader = await SessionTranscriptReader.open(summary.appSessionId, segment, path, 'primary');
  if (!current()) return 0;
  const files = new SessionFiles();
  for (let line = 0; line < reader.lineCount; line += 128) {
    for (const event of reader.windowLineRange(line, line + 127, 0)) files.observe(event);
    await setImmediate();
    if (!current()) return 0;
  }
  const count = files.capture(library, summary, project, since);
  library.setMetaKey(key, stamp);
  return count;
}
