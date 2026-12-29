import type { SessionSummary } from '@droidex/protocol';
import { canonicalPath } from './filesystemPaths.js';

export interface SessionListFilterOptions {
  workspaceCwds?: string[];
  includePlainChats?: boolean;
}

export interface SessionListPage {
  sessions: SessionSummary[];
  catalogComplete?: boolean;
}

export function filterSessionListSummaries(
  summaries: SessionSummary[],
  options: SessionListFilterOptions,
): SessionListPage {
  if (options.workspaceCwds === undefined && options.includePlainChats === undefined) {
    return { sessions: summaries, catalogComplete: true };
  }

  const requested = new Set<string>();
  for (const cwd of (options.workspaceCwds ?? []).filter(Boolean)) {
    requested.add(canonicalPath(cwd));
  }
  if (requested.size === 0 && !options.includePlainChats) {
    return { sessions: [] };
  }

  const listed: SessionSummary[] = [];
  const canonicalByCwd = new Map<string, string>();
  for (const summary of summaries) {
    // The Project view reads its chats wherever its folder is, open in the sidebar or not.
    if (!summary.cwd || summary.projectTools) {
      if (options.includePlainChats) listed.push(summary);
      continue;
    }
    if (requested.size === 0) continue;
    let canonicalCwd = summary.cwd;
    if (!requested.has(canonicalCwd)) {
      canonicalCwd = canonicalByCwd.get(summary.cwd) ?? canonicalPath(summary.cwd);
      canonicalByCwd.set(summary.cwd, canonicalCwd);
    }
    if (requested.has(canonicalCwd)) listed.push(summary);
  }

  return { sessions: withStartedChats(listed, summaries).sort(byNewestFirst) };
}

// The sidebar seats a chat under the one that started it, so it is listed with
// that one even when its own folder is not requested.
function withStartedChats(listed: SessionSummary[], summaries: SessionSummary[]): SessionSummary[] {
  const started = summaries.filter((summary) => summary.startedBy?.by === 'chat');
  const ids = new Set(listed.map((summary) => summary.appSessionId));
  // A set also visits what is added on the way, so a chain is followed whole.
  for (const id of ids) {
    for (const { appSessionId, startedBy } of started) {
      if (startedBy?.by === 'chat' && startedBy.appSessionId === id) ids.add(appSessionId);
    }
  }
  return summaries.filter((summary) => ids.has(summary.appSessionId));
}

function byNewestFirst(left: SessionSummary, right: SessionSummary): number {
  return right.updatedAt - left.updatedAt;
}
