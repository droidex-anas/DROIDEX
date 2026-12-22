import { useState } from 'react';
import { RefreshCw } from '@droidex/icons';
import { canonicalPrUrl, type PrWatch, type PrWatchMode } from '@droidex/protocol';
import { useStoreSelector } from '../hooks/useStore';
import { bridge } from '../lib/bridge';
import { prKind } from '../lib/github';
import { prWatchOn } from '../lib/prWatches';
import { prEnded, pullRequestNews } from '../lib/pullRequestNews';
import { shownPullRequest } from '../lib/shownPullRequest';
import { PullRequestCard } from './PullRequestCard';
import type { PullRequestTurn } from './pullRequestTurn';
import { Button } from './ui/Button';

const ACTIVITY = {
  opened: 'Opened this pull request',
  pushed: 'Pushed to this pull request',
};

/** A chat's live card for one pull request. It updates in place and keeps its last state once the PR ends. */
export default function ChatPullRequestCard({
  appSessionId,
  url,
  action,
}: {
  appSessionId: string;
  url: string;
  action?: PullRequestTurn['action'];
}) {
  const metadata = useStoreSelector((state) => state.chatMetadata[appSessionId]);
  const watches = useStoreSelector((state) => state.prWatches);
  // What Factory Droid's own auto-fix last said of this PR, and when.
  const droid = useStoreSelector((state) => {
    const key = canonicalPrUrl(url);
    return pullRequestNews(state, appSessionId).has(key)
      ? state.pullRequestUpdates[appSessionId]?.get(key)
      : undefined;
  });
  const pr = shownPullRequest(url, metadata, watches);
  // Droid saying the PR merged or closed stands only over an older read of
  // GitHub: a PR reopened since then is open, and no longer Droid's.
  const stale = !!droid && prEnded(droid.update) && (pr.observedAt ?? 0) > droid.ts;
  const news = stale ? undefined : droid?.update;
  const state = prEnded(news) ? news?.change.toUpperCase() : pr.state;
  const kind = state === undefined ? undefined : prKind({ ...pr, state });
  const open = kind !== 'merged' && kind !== 'closed';
  const watch = prWatchOn(watches, url);
  return (
    <PullRequestCard
      pr={{ ...pr, state }}
      watch={watch}
      activity={action && ACTIVITY[action]}
      // One watcher per pull request: a PR Droid watches offers no Auto-fix.
      autoFixFor={news ? undefined : appSessionId}
    >
      {open &&
        (news ? (
          // Droid's switch lives in the Factory app, so this says only who watches and its latest news.
          <p role="status" className="truncate px-3 pb-3 text-caption text-muted">
            Droid is watching
            {news.change === 'comment' && ` · New comment${news.from ? ` from ${news.from}` : ''}`}
          </p>
        ) : (
          <WatchFooter appSessionId={appSessionId} url={url} watch={watch} />
        ))}
    </PullRequestCard>
  );
}

/** When GitHub was last asked about the PR, and whether the chat hears of its changes. */
function WatchFooter({
  appSessionId,
  url,
  watch,
}: {
  appSessionId: string;
  url: string;
  watch: PrWatch | undefined;
}) {
  // Every check replaces the watch, which ends the wait for the one asked for here.
  const [asked, setAsked] = useState<PrWatch>();
  const followed = watch?.chats.includes(appSessionId) ?? false;
  const set = (mode: PrWatchMode) =>
    bridge.send({ type: 'pr_watch.set', appSessionId, mode, prUrl: url });
  return (
    <div className="flex items-center gap-1 pb-2 pl-3 pr-1 pt-1">
      <span role="status" className="min-w-0 flex-1 truncate text-caption tabular-nums text-muted">
        {followed ? lastCheck(watch) : 'Not watched'}
      </span>
      {followed && (
        <Button
          variant="ghost"
          size="sm"
          icon={RefreshCw}
          aria-label="Check now"
          title="Check now"
          loading={asked === watch}
          busy={asked === watch}
          onClick={() => {
            if (bridge.send({ type: 'pr_watch.check' })) setAsked(watch);
          }}
        />
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          set(followed ? 'off' : 'notify');
        }}
      >
        {followed ? 'Stop watching' : 'Watch'}
      </Button>
    </div>
  );
}

function lastCheck(watch: PrWatch | undefined): string {
  if (watch?.lastError) return watch.lastError;
  if (!watch?.lastCheckedAt) return 'Checking…';
  const time = new Date(watch.lastCheckedAt);
  return `Checked ${time.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}
