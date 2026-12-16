import { canonicalPrUrl, type TranscriptEvent } from '@droidex/protocol';
import { useStoreSelector } from '../hooks/useStore';
import { prEnded, pullRequestNews } from '../lib/pullRequestNews';
import { shownPullRequest } from '../lib/shownPullRequest';
import { PullRequestCard } from './PullRequestCard';
import type { PullRequestTurn } from './pullRequestTurn';

export interface TurnPullRequestItem {
  type: 'pullRequest';
  key: string;
  tailEventId: string;
  appSessionId: string;
  action?: PullRequestTurn['action'];
}

const NO_EVENTS: TranscriptEvent[] = [];

const ACTIVITY = {
  opened: 'Opened this pull request',
  pushed: 'Pushed to this pull request',
};

// The chat's pull request, under the reply of the turn that last worked on it.
export default function TurnPullRequestCard({ item }: { item: TurnPullRequestItem }) {
  const { appSessionId } = item;
  const metadata = useStoreSelector((state) => state.chatMetadata[appSessionId]);
  const watch = useStoreSelector((state) => state.prAutoFixWatches[appSessionId]);
  // The watch's newer read of the PR wins over the chat's link: a merged PR offers no Auto-fix.
  const shown = shownPullRequest(undefined, metadata, watch);
  const url = shown && canonicalPrUrl(shown.pr.url);
  // What Factory Droid's own auto-fix last said of this PR.
  const droidNews = useStoreSelector((state) =>
    url === undefined
      ? undefined
      : pullRequestNews(state.transcripts[appSessionId] ?? NO_EVENTS).get(url),
  );
  if (!shown) return null;
  // Droid's news that the PR merged or closed is newer than the chat's link.
  const ended = prEnded(droidNews) ? droidNews?.change.toUpperCase() : undefined;
  // While Auto-fix or Droid watches this PR the card lives in the Background
  // tab, so it folds away here and unfolds again when the watch ends.
  const moved =
    !ended &&
    (!!droidNews || (!!watch?.enabled && !!watch.prUrl && canonicalPrUrl(watch.prUrl) === url));
  return (
    <div
      inert={moved}
      data-open={!moved || undefined}
      className={`expand-rows ${moved ? 'opacity-0' : ''}`}
    >
      {/* The fold clips, with room for the card's shadow while it shows. */}
      <div
        className={`min-h-0 overflow-clip ${moved ? '' : '[overflow-clip-margin:theme(spacing.4)]'}`}
      >
        <PullRequestCard
          pr={ended ? { ...shown.pr, state: ended } : shown.pr}
          watch={watch}
          activity={item.action && ACTIVITY[item.action]}
          // One watcher per pull request: a PR Droid watches offers no Auto-fix.
          autoFixFor={shown.watchable && !droidNews ? appSessionId : undefined}
        />
      </div>
    </div>
  );
}
