import type { FeedItem } from '../../components/chatFeed';
import { isThreadReport, threadReports } from './threadNotices';

type WorkedItem = Extract<FeedItem, { type: 'worked' }>;

// Feed items keep their identity while a chat grows, so each is read once.
const approvalNotices = new WeakMap<FeedItem, boolean>();
// The fold built for a run, by its first item, reused while the run is unchanged.
const folds = new WeakMap<FeedItem, WorkedItem>();

function isApprovalNotice(item: FeedItem): boolean {
  if (item.type !== 'message' || item.event.author !== 'user') return false;
  if (!isThreadReport(item.event.text)) return false;
  let known = approvalNotices.get(item);
  if (known === undefined) {
    const reports = threadReports(item.event.text);
    known = reports?.every((report) => report.from?.action === 'needs approval') === true;
    approvalNotices.set(item, known);
  }
  return known;
}

const decisions = new WeakMap<FeedItem, boolean>();

function callsThreadApprove(item: FeedItem): boolean {
  if (item.type === 'worked') return item.items.some(callsThreadApprove);
  return (
    item.type === 'tools' &&
    item.events.some(
      (event) => event.kind === 'tool_call' && event.toolName?.endsWith('thread_approve'),
    )
  );
}

// Settled work in which the lead decided the request itself. Work that only
// led to a question for the user is not one, so that question stays in view.
function isDecision(item: FeedItem): boolean {
  if (item.type !== 'worked' || item.runningSince != null) return false;
  let known = decisions.get(item);
  if (known === undefined) {
    known = callsThreadApprove(item);
    decisions.set(item, known);
  }
  return known;
}

// What the lead said after deciding.
function isNote(item: FeedItem): boolean {
  return item.type === 'message' && item.event.author !== 'user';
}

function foldOf(run: FeedItem[], requests: number): WorkedItem {
  const known = folds.get(run[0]);
  if (known?.items.length === run.length && known.items.every((item, i) => item === run[i]))
    return known;
  const fold: WorkedItem = {
    type: 'worked',
    key: `approvals-${run[0].key}`,
    items: run,
    durationMs: 0,
    label: `${String(requests)} approval requests`,
  };
  folds.set(run[0], fold);
  return fold;
}

/**
 * Folds a lead's back-to-back approval exchanges into one line. An agent that
 * asks before every command would otherwise fill the chat with a request and a
 * one-line answer each. Only requests the lead answered fold, and the latest
 * exchange of a run stays in view.
 *
 * Runs cross turns, which the feed's incremental projection does not, so this
 * reads the finished feed. `rebuiltFromIndex` is the first item an append may
 * have changed; it comes back as the matching index in the folded feed, moved
 * up to a fold whose run reaches that far, since a new request grows it. The same array
 * comes back when nothing folds.
 */
export function foldApprovalRuns(
  items: FeedItem[],
  rebuiltFromIndex = 0,
): { items: FeedItem[]; rebuiltFromIndex: number } {
  const out: FeedItem[] = [];
  let rebuilt: number | undefined;
  let foldedAny = false;
  let grownFold: number | undefined;
  const reach = (sourceEnd: number) => {
    if (rebuilt === undefined && sourceEnd > rebuiltFromIndex) rebuilt = out.length;
  };
  let index = 0;
  while (index < items.length) {
    const exchanges: number[] = [];
    let end = index;
    while (end + 1 < items.length && isApprovalNotice(items[end]) && isDecision(items[end + 1])) {
      exchanges.push(end);
      end += 2;
      while (end < items.length && (isDecision(items[end]) || isNote(items[end]))) end += 1;
    }
    const folded = exchanges.length - 1;
    if (folded < 2) {
      reach(index + 1);
      out.push(items[index]);
      index += 1;
      continue;
    }
    const latest = exchanges[folded];
    reach(latest);
    if (end >= rebuiltFromIndex && grownFold === undefined) grownFold = out.length;
    foldedAny = true;
    out.push(foldOf(items.slice(index, latest), folded));
    index = latest;
  }
  if (!foldedAny) return { items, rebuiltFromIndex };
  return { items: out, rebuiltFromIndex: Math.min(rebuilt ?? out.length, grownFold ?? out.length) };
}
