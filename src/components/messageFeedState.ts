import type { FeedItem } from './chatFeed';
import { tailTimestamp } from './chatFeedTurns';
import type { TranscriptEvent } from '@droidex/protocol';

export interface FinalResponseKeyState {
  identity: string;
  latestPromptEvent: TranscriptEvent | undefined;
  settledKeys: ReadonlySet<string>;
  liveKeys: ReadonlySet<string>;
}

/** Keeps completed-turn response keys stable while only re-reading the live turn. */
export function projectFinalResponseKeys(
  previous: FinalResponseKeyState | null,
  identity: string,
  items: FeedItem[],
  updateKind: 'full' | 'append' | 'prepend',
): FinalResponseKeyState {
  const { index: latestPromptIndex, event: latestPromptEvent } = latestPrompt(items);
  const projectedLiveKeys = finalResponseKeysInRange(items, latestPromptIndex + 1);
  const liveKeys = reuseLiveKeys(previous, identity, projectedLiveKeys);

  if (
    previous?.identity === identity &&
    updateKind === 'append' &&
    previous.latestPromptEvent === latestPromptEvent
  ) {
    return { ...previous, liveKeys };
  }

  const settledKeys = new Set<string>();
  let pendingKey: string | undefined;
  for (let index = 0; index < latestPromptIndex; index += 1) {
    const item = items.at(index);
    if (!item) continue;
    if (item.type === 'message' && item.event.author === 'user') {
      if (pendingKey) settledKeys.add(pendingKey);
      pendingKey = undefined;
    } else if (isResponse(item)) {
      pendingKey = item.key;
    }
  }
  if (pendingKey) settledKeys.add(pendingKey);
  return { identity, latestPromptEvent, settledKeys, liveKeys };
}

// Copy the turn's settled final response even while a later turn is streaming.
// The in-flight answer stays in liveKeys until the session is idle.
export function isCopyableFinalResponse(
  key: string,
  state: FinalResponseKeyState,
  pending: boolean,
): boolean {
  return state.settledKeys.has(key) || (!pending && state.liveKeys.has(key));
}

// Which answers an idle chat can fork from. The latest forks the whole
// conversation. An earlier one forks through itself, so it needs the point its
// provider forks at; answers recorded without one offer no fork.
export function forkOffer(
  item: FeedItem,
  state: FinalResponseKeyState,
): { forkPointId?: string } | undefined {
  if (state.liveKeys.has(item.key)) return {};
  if (item.type !== 'message' || !state.settledKeys.has(item.key)) return undefined;
  const { forkPointId } = item.event;
  return forkPointId ? { forkPointId } : undefined;
}

function reuseLiveKeys(
  previous: FinalResponseKeyState | null,
  identity: string,
  next: ReadonlySet<string>,
): ReadonlySet<string> {
  return previous?.identity === identity ? stableLiveKeys(previous.liveKeys, next) : next;
}

// The live set is at most one key; reuse the previous reference when its
// content is unchanged so chunk memoization can compare it by identity.
function stableLiveKeys(
  previous: ReadonlySet<string>,
  next: ReadonlySet<string>,
): ReadonlySet<string> {
  if (previous.size !== next.size) return next;
  for (const key of next) {
    if (!previous.has(key)) return next;
  }
  return previous;
}

function finalResponseKeysInRange(items: FeedItem[], start: number): ReadonlySet<string> {
  let finalKey: string | undefined;
  for (let index = Math.max(0, start); index < items.length; index += 1) {
    const item = items.at(index);
    if (!item) continue;
    if (isResponse(item)) finalKey = item.key;
  }
  return finalKey ? new Set([finalKey]) : new Set();
}

// A clamped report is a step of its turn, never the response a steer ends.
function isResponse(item: FeedItem): boolean {
  return item.type === 'message' && item.event.author !== 'user' && !item.clamped;
}

export function appendedFeedItemKeysFromProjection(
  items: readonly { key: string }[],
  previous: { identity: string; items: readonly { key: string }[] } | null,
  identity: string,
  updateKind: 'full' | 'append' | 'prepend',
  rebuiltFromItemIndex: number,
): Set<string> {
  const appended = new Set<string>();
  if (previous?.identity !== identity || updateKind !== 'append') return appended;
  const start = Math.max(0, Math.min(rebuiltFromItemIndex, items.length, previous.items.length));
  const previousSuffixKeys = new Set<string>();
  for (let index = start; index < previous.items.length; index += 1) {
    const key = previous.items.at(index)?.key;
    if (key !== undefined) previousSuffixKeys.add(key);
  }
  for (let index = items.length - 1; index >= start; index -= 1) {
    const key = items.at(index)?.key;
    if (key === undefined) continue;
    if (previousSuffixKeys.has(key)) break;
    appended.add(key);
  }
  return appended;
}

// A forked chat's inherited history ends right before the first prompt sent at
// or after the fork. -1 while that history is not loaded into the feed.
export function lastInheritedItemIndex(items: readonly FeedItem[], forkedAt: number): number {
  let firstForkPrompt = items.length;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items.at(index);
    if (item?.type !== 'message' || item.event.author !== 'user') continue;
    if (item.event.ts < forkedAt) break;
    firstForkPrompt = index;
  }
  return firstForkPrompt - 1;
}

// Where a chat opened with unread replies starts its new ones: the first item
// holding something newer than the reader last saw. The feed does not always
// draw in time order (a tool's card can sit under the answer that followed
// it), so every item is weighed, not only the tail. -1 when nothing read sits
// above it, or once the reader has written in the chat since opening it.
export function firstUnreadItemIndex(
  items: readonly FeedItem[],
  mark: { lastSeenAt: number; openedAt: number },
): number {
  let first = -1;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items.at(index);
    if (!item) continue;
    if (item.type === 'message' && item.event.author === 'user' && item.event.ts > mark.openedAt)
      return -1;
    const newest = newestTimestamp(item);
    if (newest !== undefined && newest > mark.lastSeenAt) first = index;
  }
  return first > 0 ? first : -1;
}

// A turn's fold is as new as its last step.
function newestTimestamp(item: FeedItem): number | undefined {
  if (item.type !== 'worked') return tailTimestamp(item);
  for (let index = item.items.length - 1; index >= 0; index -= 1) {
    const step = item.items.at(index);
    const newest = step && newestTimestamp(step);
    if (newest !== undefined) return newest;
  }
  return undefined;
}

function latestPrompt(items: readonly FeedItem[]): {
  index: number;
  event: TranscriptEvent | undefined;
} {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items.at(index);
    if (!item) continue;
    if (item.type === 'message' && item.event.author === 'user') {
      return { index, event: item.event };
    }
  }
  return { index: -1, event: undefined };
}
