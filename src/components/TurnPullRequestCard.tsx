import { useStoreSelector } from '../hooks/useStore';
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
  if (!shown) return null;
  return (
    <PullRequestCard
      pr={shown.pr}
      watch={watch}
      activity={item.action && ACTIVITY[item.action]}
      autoFixFor={shown.watchable ? appSessionId : undefined}
    />
  );
}
