import type { SessionSummary } from '@droidex/protocol';
import { canonicalPath } from './filesystemPaths.js';

// Opening a folder a Droid CLI has been used in should feel familiar without
// dragging in years of unrelated conversations: show the handful of most recent
// pre-existing sessions, and from then on the sessions DROIDEX itself ran. Five
// matches the sidebar's page size, so a freshly opened workspace fills exactly
// one page and the rest stays one click away.
const FAMILIAR_PREEXISTING_SESSIONS_PER_WORKSPACE = 5;

export interface SessionListFilterOptions {
  workspaceCwds?: string[];
  includePlainChats?: boolean;
  // Workspaces whose pre-existing bound the user lifted via "Show earlier".
  revealEarlierCwds?: string[];
}

export interface SessionListPage {
  sessions: SessionSummary[];
  // Pre-existing sessions withheld per requested cwd. A missing key means the
  // folder has nothing more to reveal.
  earlierSessionsByCwd: Record<string, number>;
  catalogComplete?: boolean;
}

// `isAppOwned` answers "did DROIDEX run this session": true for anything with a
// persisted app-session row or a live runtime, false for a session file some
// other Droid client wrote.
export function filterSessionListSummaries(
  summaries: SessionSummary[],
  options: SessionListFilterOptions,
  isAppOwned: (summary: SessionSummary) => boolean,
): SessionListPage {
  if (
    options.workspaceCwds === undefined &&
    options.includePlainChats === undefined &&
    options.revealEarlierCwds === undefined
  ) {
    return { sessions: summaries, earlierSessionsByCwd: {}, catalogComplete: true };
  }

  const requestedByCanonicalCwd = new Map<string, string>();
  for (const cwd of (options.workspaceCwds ?? []).filter(Boolean)) {
    const canonicalCwd = canonicalPath(cwd);
    if (!requestedByCanonicalCwd.has(canonicalCwd)) requestedByCanonicalCwd.set(canonicalCwd, cwd);
  }
  if (requestedByCanonicalCwd.size === 0 && !options.includePlainChats) {
    return { sessions: [], earlierSessionsByCwd: {} };
  }

  const { byCwd, unboundChats } = groupByWorkspace(
    summaries,
    new Set(requestedByCanonicalCwd.keys()),
  );
  // Folder-less and Project chats only exist because DROIDEX created them, so
  // the pre-existing bound has nothing to say about them.
  const listed = options.includePlainChats ? unboundChats : [];
  const revealed = new Set((options.revealEarlierCwds ?? []).filter(Boolean).map(canonicalPath));
  const earlierSessionsByCwd: Record<string, number> = {};

  for (const [canonicalCwd, cwd] of requestedByCanonicalCwd) {
    const group = (byCwd.get(canonicalCwd) ?? []).sort(byNewestFirst);
    if (revealed.has(canonicalCwd)) {
      listed.push(...group);
      continue;
    }
    const { shown, withheld } = boundPreexisting(group, isAppOwned);
    listed.push(...shown);
    if (withheld > 0) earlierSessionsByCwd[cwd] = withheld;
  }

  return { sessions: listed.sort(byNewestFirst), earlierSessionsByCwd };
}

function groupByWorkspace(
  summaries: SessionSummary[],
  requested: Set<string>,
): { byCwd: Map<string, SessionSummary[]>; unboundChats: SessionSummary[] } {
  const byCwd = new Map<string, SessionSummary[]>();
  const unboundChats: SessionSummary[] = [];
  const canonicalByCwd = new Map<string, string>();
  for (const summary of summaries) {
    // The Project view reads its chats wherever its folder is, open in the sidebar or not.
    if (!summary.cwd || summary.projectTools) {
      unboundChats.push(summary);
      continue;
    }
    if (requested.size === 0) continue;
    let canonicalCwd = summary.cwd;
    if (!requested.has(canonicalCwd)) {
      canonicalCwd = canonicalByCwd.get(summary.cwd) ?? canonicalPath(summary.cwd);
      canonicalByCwd.set(summary.cwd, canonicalCwd);
    }
    if (!requested.has(canonicalCwd)) continue;
    const group = byCwd.get(canonicalCwd) ?? [];
    group.push(summary);
    byCwd.set(canonicalCwd, group);
  }
  return { byCwd, unboundChats };
}

// Keeps every app-owned session plus the newest few pre-existing ones. The
// group must already be newest-first.
function boundPreexisting(
  group: SessionSummary[],
  isAppOwned: (summary: SessionSummary) => boolean,
): { shown: SessionSummary[]; withheld: number } {
  const shown: SessionSummary[] = [];
  let preexisting = 0;
  let withheld = 0;
  for (const summary of group) {
    if (isAppOwned(summary)) {
      shown.push(summary);
    } else if (preexisting < FAMILIAR_PREEXISTING_SESSIONS_PER_WORKSPACE) {
      preexisting += 1;
      shown.push(summary);
    } else {
      withheld += 1;
    }
  }
  return { shown, withheld };
}

function byNewestFirst(left: SessionSummary, right: SessionSummary): number {
  return right.updatedAt - left.updatedAt;
}
