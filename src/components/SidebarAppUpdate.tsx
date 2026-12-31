import { X } from '@droidex/icons';
import { markReleaseNotesRead } from '../features/release-notes/readVersion';
import { setReleaseNotesOpen } from '../features/release-notes/releaseNotesOpen';
import { appUpdateLabel, type AppUpdate } from '../lib/appUpdate';
import { AppUpdateButton } from './AppUpdateButton';
import { Button } from './ui/Button';
import { cn } from './ui/cn';
import { Tooltip } from './ui/Tooltip';

/**
 * A new release on its own line above the profile, from being offered to the
 * restart, and once more after it. Its words open what is new in it.
 */
export default function SidebarAppUpdate({
  update,
  onNavigate,
}: {
  update: AppUpdate;
  onNavigate: (() => void) | undefined;
}) {
  const isWorking = ['downloading', 'preparing', 'restarting'].includes(update.status);
  const error = update.status === 'failed' ? update.error : '';
  return (
    <div className="row-open">
      <div>
        <div className="relative mb-2 flex h-control-md items-center gap-2 overflow-hidden rounded-md bg-elevated pr-0.5">
          {/* Holds the button too, so focusing it also tells why an update failed. */}
          <Tooltip
            className="min-w-0 flex-1 items-center gap-2"
            label={error || `See what’s new in ${update.version}`}
            disabled={update.status === 'idle'}
          >
            <span role="status" className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => {
                  setReleaseNotesOpen(true);
                  onNavigate?.();
                }}
                className="flex h-control-md w-full select-none items-center rounded-md pl-3 pr-2 text-left text-body transition-colors hover:bg-raised-hover focus-visible:-outline-offset-2"
              >
                <span className={cn('truncate', isWorking ? 'shimmer-text' : 'text-primary')}>
                  {update.status === 'idle'
                    ? `What’s new in ${update.current}`
                    : appUpdateLabel(update)}
                  {error && <span className="sr-only">. {error}</span>}
                </span>
              </button>
            </span>
            <AppUpdateButton update={update} />
          </Tooltip>
          {update.status === 'idle' && (
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              aria-label="Dismiss"
              onClick={() => {
                markReleaseNotesRead(update.current);
              }}
            />
          )}
          {update.status === 'downloading' && (
            <>
              <span className="pr-2.5 text-caption tabular-nums text-muted">{update.percent}%</span>
              <span
                role="progressbar"
                aria-label="Update download"
                aria-valuenow={update.percent}
                className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-update transition-transform duration-quick ease-out"
                style={{ transform: `scaleX(${String(update.percent / 100)})` }}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
