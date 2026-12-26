import {
  isOpenCommitment,
  type BotCommitment,
  type BotRecord,
  type BotTimelineEvent,
} from './botStore.js';

/** The newest events a commitment keeps, and how much of any one of them. */
const TIMELINE_EVENTS = 200;
const TIMELINE_TEXT_CHARS = 2_000;

const STATUS_TEXT: Record<BotCommitment['status'], string> = {
  waiting: 'Waiting.',
  ready: 'Ready to start.',
  running: 'Work is under way.',
  'needs-user': 'Waiting for you.',
  paused: 'Paused.',
  verified: 'Done and checked.',
  failed: 'Failed.',
  cancelled: 'Cancelled.',
};

function addEvent(draft: BotRecord, event: BotTimelineEvent): void {
  draft.timeline.push({ ...event, text: event.text.slice(0, TIMELINE_TEXT_CHARS) });
  const own = draft.timeline.filter(({ commitmentId }) => commitmentId === event.commitmentId);
  const dropped = new Set(own.slice(0, -TIMELINE_EVENTS));
  if (dropped.size > 0) draft.timeline = draft.timeline.filter((item) => !dropped.has(item));
}

/**
 * Adds an event the row should say at once, unless its chat has done more
 * since. `preview` is DROIDEX's words, never a model's.
 */
export function showEvent(draft: BotRecord, event: BotTimelineEvent, preview: string): void {
  const { commitmentId, chat, at } = event;
  const isPast = draft.timeline.some((other) => chat && other.chat === chat && other.at > at);
  addEvent(draft, event);
  const item = draft.commitments.find((other) => other.commitmentId === commitmentId);
  // How it ended stays its last word, also when its agents are stopped afterwards.
  if (!item || isPast || !isOpenCommitment(item)) return;
  item.preview = preview;
  item.changedAt = Math.max(item.changedAt, at);
}

/** Every status change, whichever rule made it, becomes one event. */
export function recordStatusChanges(before: BotRecord, draft: BotRecord, at: number): void {
  const statuses = new Map(before.commitments.map((item) => [item.commitmentId, item.status]));
  for (const { commitmentId, status } of draft.commitments) {
    if (statuses.get(commitmentId) !== status)
      addEvent(draft, { commitmentId, at, kind: 'status', text: STATUS_TEXT[status] });
  }
}
