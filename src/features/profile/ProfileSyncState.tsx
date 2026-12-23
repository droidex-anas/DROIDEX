import { RefreshCw } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { StatusText } from '../../components/ui/StatusText';
import type { UsageSyncState } from '../../../packages/remote/src/usage';
import type { ProfileUsageSnapshot } from './profileShare';

const SOURCES: { key: keyof ProfileUsageSnapshot['sync']['sources']; label: string }[] = [
  { key: 'jsonl', label: 'Claude Code and Codex' },
  { key: 'droid', label: 'Droid' },
  { key: 'openCode', label: 'OpenCode' },
];

const STATE_LABEL: Record<UsageSyncState, string> = {
  indexing: 'Reading history',
  ready: 'Done',
  error: 'Needs attention',
};

// Shown while any source is still indexing or has failed. Totals stay hidden
// until every source is ready, so a partial ledger is never presented as real.
export function ProfileSyncState({
  sync,
  refreshing,
  onRefresh,
}: {
  sync: ProfileUsageSnapshot['sync'];
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const failed = sync.status === 'error';
  return (
    <Card as="section" padded aria-label="Usage indexing" role="status">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-body-strong text-primary">
            {failed ? 'Indexing needs attention' : 'Indexing your local history'}
          </h3>
          <p className="mt-1 max-w-md text-body text-muted">
            {failed
              ? 'One source could not be read. Restart DROIDEX, then check again. Sharing stays off until every source is complete.'
              : 'Your totals, activity and sharing appear once every source is read. This runs on this computer only.'}
          </p>
        </div>
        <Button
          variant="ghost"
          disabled={refreshing}
          onClick={onRefresh}
          icon={
            <span
              className={`inline-flex size-icon-md shrink-0 items-center justify-center ${
                refreshing ? 'motion-safe:animate-spin motion-safe:will-change-transform' : ''
              }`}
              aria-hidden="true"
            >
              <RefreshCw className="block size-full" aria-hidden="true" />
            </span>
          }
        >
          Check again
        </Button>
      </div>
      {!failed && (
        <div className="mt-4 h-1 overflow-hidden rounded-full bg-elevated">
          <div className="profile-indeterminate h-full w-1/3 rounded-full bg-muted/50" />
        </div>
      )}
      <ul className="mt-4 grid gap-2 sm:grid-cols-3">
        {SOURCES.map((source) => {
          const state = sync.sources[source.key];
          return (
            <li key={source.key} className="rounded-lg bg-elevated/60 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-body text-primary">{source.label}</p>
                <StatusText tone={state === 'error' ? 'danger' : 'neutral'}>
                  {STATE_LABEL[state]}
                </StatusText>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
