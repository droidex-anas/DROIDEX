import { canonicalPrUrl, type PullRequestUpdate, type TranscriptEvent } from '@droidex/protocol';

// Selectors run on every store update; read a transcript once, for every caller.
const newsByTranscript = new WeakMap<readonly TranscriptEvent[], Map<string, PullRequestUpdate>>();

/** The latest news a watcher outside DROIDEX (Factory Droid's own PR auto-fix)
    left in a chat about each pull request, by canonical URL, newest last. A
    subagent's news is its own, not the chat's. */
export function pullRequestNews(
  transcript: readonly TranscriptEvent[],
): ReadonlyMap<string, PullRequestUpdate> {
  let news = newsByTranscript.get(transcript);
  if (news) return news;
  news = new Map();
  for (const event of transcript) {
    if (!event.pullRequestUpdate || event.role !== 'primary') continue;
    const url = canonicalPrUrl(event.pullRequestUpdate.url);
    news.delete(url);
    news.set(url, event.pullRequestUpdate);
  }
  newsByTranscript.set(transcript, news);
  return news;
}

/** Whether the news is that the pull request merged or closed. */
export function prEnded(update: PullRequestUpdate | undefined): boolean {
  return update?.change === 'merged' || update?.change === 'closed';
}
