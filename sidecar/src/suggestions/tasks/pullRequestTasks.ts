import type { PrWatch } from '@droidex/protocol';
import { confidenceIn, taskKey, type OpenTask } from './reconcileTasks.js';
import { shortTitle } from './readChatTasks.js';

/**
 * Pull requests a chat follows whose checks failed. GitHub's own state decides,
 * so nothing said in a chat can settle one, and Auto-fix already looks after its own.
 */
export function failingPullRequestTasks(
  watches: readonly PrWatch[],
  now: number,
  isHere: (appSessionId: string) => boolean,
): OpenTask[] {
  return watches.flatMap((watch) => {
    const { checks, autoFix, prNumber, prUrl } = watch;
    const chats = watch.chats.filter(isHere);
    const isLookedAfter = autoFix !== undefined && autoFix.status !== 'paused';
    if (watch.prState !== 'OPEN' || !checks?.failed || isLookedAfter || chats.length === 0)
      return [];
    const updatedAt = watch.newsAt ?? watch.lastCheckedAt ?? now;
    const name = watch.title ? `“${shortTitle(watch.title)}”` : `#${String(prNumber)}`;
    return {
      key: taskKey([prUrl]),
      terms: [prUrl],
      kind: 'broken',
      title: `Fix the failing checks on ${name}`,
      quote: `Failing: ${checks.failing.join(', ')}`,
      done: [],
      left: checks.failing,
      sources: chats.map((chat) => ({ chat, ts: updatedAt })),
      updatedAt,
      confidence: confidenceIn('broken', 'user', updatedAt, now),
    };
  });
}
