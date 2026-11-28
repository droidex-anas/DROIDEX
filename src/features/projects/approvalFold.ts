import type { FeedItem } from '../../components/chatFeed';
import { threadReports } from './threadNotices';

function isApprovalNotice(item: FeedItem): boolean {
  if (item.type !== 'message' || item.event.author !== 'user') return false;
  const reports = threadReports(item.event.text);
  return reports?.every((report) => report.from?.action === 'needs approval') === true;
}

// What the lead did about a request: its settled work and its reply.
function isDecision(item: FeedItem): boolean {
  if (item.type === 'worked') return item.runningSince == null;
  return item.type === 'message' && item.event.author !== 'user';
}

/**
 * Folds a lead's back-to-back approval decisions into one line. An agent that
 * asks before every command would otherwise fill the chat with a request and a
 * one-line answer each. The latest exchange of a run stays in view: it is the
 * one that may still be undecided, or where the lead turned to the user.
 */
export function foldApprovalRuns(items: FeedItem[]): FeedItem[] {
  const out: FeedItem[] = [];
  let index = 0;
  while (index < items.length) {
    const starts: number[] = [];
    let end = index;
    while (end < items.length && isApprovalNotice(items[end])) {
      starts.push(end);
      end += 1;
      while (end < items.length && isDecision(items[end])) end += 1;
    }
    const folded = starts.length - 1;
    if (folded < 2) {
      out.push(items[index]);
      index += 1;
      continue;
    }
    const lastStart = starts[folded];
    const run = items.slice(index, lastStart);
    out.push({
      type: 'worked',
      key: `approvals-${run[0].key}`,
      items: run,
      durationMs: 0,
      label: `Handled ${String(folded)} approval requests`,
    });
    index = lastStart;
  }
  return out;
}
