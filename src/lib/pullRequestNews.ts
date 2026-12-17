import {
  canonicalPrUrl,
  type PullRequestUpdate,
  type TimedPullRequestUpdate,
} from '@droidex/protocol';
import type { AppState } from '../hooks/useStore';
import { isNormalChat } from './sessions';

const NO_NEWS: ReadonlyMap<string, PullRequestUpdate> = new Map();
// Selectors run on every store update; the news changes only with its state.
const newsByState = new WeakMap<
  ReadonlyMap<string, TimedPullRequestUpdate>,
  ReadonlyMap<string, PullRequestUpdate>
>();

/** The latest news a watcher outside DROIDEX (Factory Droid's own PR auto-fix)
    left in a chat about each pull request, by canonical URL, newest last. A
    subagent's news is its own, not the chat's. */
export function pullRequestNews(
  state: Pick<AppState, 'sessions' | 'pullRequestUpdates'>,
  appSessionId: string,
): ReadonlyMap<string, PullRequestUpdate> {
  if (!isNormalChat(state.sessions, appSessionId)) return NO_NEWS;
  const updates = state.pullRequestUpdates[appSessionId];
  if (!updates) return NO_NEWS;
  let news = newsByState.get(updates);
  if (!news) {
    news = new Map([...updates].map(([url, entry]) => [url, entry.update]));
    newsByState.set(updates, news);
  }
  return news;
}

/** Folds Droid's PR news into a chat's state, newest last; a history read
    never replaces news that arrived live meanwhile. */
export function withPullRequestUpdates(
  state: AppState,
  appSessionId: string,
  incoming: readonly TimedPullRequestUpdate[],
  source: 'history' | 'live',
): AppState {
  if (incoming.length === 0) return state;
  const updates = new Map(state.pullRequestUpdates[appSessionId]);
  for (const entry of incoming) {
    const url = canonicalPrUrl(entry.update.url);
    const previous = updates.get(url);
    // A disk read can finish after a live notice has already arrived.
    if (previous && (previous.ts > entry.ts || (source === 'history' && previous.ts === entry.ts)))
      continue;
    updates.delete(url);
    updates.set(url, entry);
  }
  const ordered = [...updates].sort(([, left], [, right]) => left.ts - right.ts);
  return {
    ...state,
    pullRequestUpdates: { ...state.pullRequestUpdates, [appSessionId]: new Map(ordered) },
  };
}

/** Whether the news is that the pull request merged or closed. */
export function prEnded(update: PullRequestUpdate | undefined): boolean {
  return update?.change === 'merged' || update?.change === 'closed';
}
