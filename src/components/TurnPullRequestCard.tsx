import { useStoreSelector } from '../hooks/useStore';
import { linkedPr } from '../lib/chatMetadata';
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
  const pr = useStoreSelector((state) => linkedPr(state.chatMetadata[appSessionId]));
  const watch = useStoreSelector((state) => state.prAutoFixWatches[appSessionId]);
  if (!pr) return null;
  return (
    <PullRequestCard
      pr={pr}
      watch={watch}
      activity={item.action && ACTIVITY[item.action]}
      autoFixFor={appSessionId}
    />
  );
}
