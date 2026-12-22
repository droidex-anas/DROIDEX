import type { BotCommitment, BotRecord, BotTimelineEvent } from './botStore.js';

/** The newest events a commitment keeps, and how much of any one of them. */
const TIMELINE_EVENTS = 200;
const TIMELINE_TEXT_CHARS = 2_000;

const STATUS_TEXT: Record<BotCommitment['status'], string> = {
  waiting: 'Waiting.',
  ready: 'Ready to start.',
  running: 'Work is under way.',
  'needs-user': 'Waiting for you.',
  paused: 'Paused.',
  verified: 'Verified complete.',
  failed: 'Failed.',
  cancelled: 'Cancelled.',
};

export function addEvent(draft: BotRecord, event: BotTimelineEvent): void {
  draft.timeline.push({ ...event, text: event.text.slice(0, TIMELINE_TEXT_CHARS) });
  const own = draft.timeline.filter(({ commitmentId }) => commitmentId === event.commitmentId);
  const dropped = new Set(own.slice(0, -TIMELINE_EVENTS));
  if (dropped.size > 0) draft.timeline = draft.timeline.filter((item) => !dropped.has(item));
}

/** Adds an event the user should see on the row at once. `preview` is DROIDEX's words, never a model's. */
export function showEvent(draft: BotRecord, event: BotTimelineEvent, preview: string): void {
  addEvent(draft, event);
  const item = draft.commitments.find(({ commitmentId }) => commitmentId === event.commitmentId);
  if (!item) return;
  item.preview = preview;
  item.changedAt = event.at;
}

/** Every status change, whichever rule made it, becomes one event. */
export function recordStatusChanges(before: BotRecord, draft: BotRecord, at: number): void {
  const statuses = new Map(before.commitments.map((item) => [item.commitmentId, item.status]));
  for (const { commitmentId, status } of draft.commitments) {
    if (statuses.get(commitmentId) !== status)
      addEvent(draft, { commitmentId, at, kind: 'status', text: STATUS_TEXT[status] });
  }
}
