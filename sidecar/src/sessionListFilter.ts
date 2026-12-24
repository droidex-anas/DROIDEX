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

  return { sessions: listed.sort(byNewestFirst) };
}

function byNewestFirst(left: SessionSummary, right: SessionSummary): number {
  return right.updatedAt - left.updatedAt;
}
