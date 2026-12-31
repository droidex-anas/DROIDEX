import { githubPrUrl, type PrWatch, type PrWatchMode } from '@droidex/protocol';
import { useStoreSelector } from '../hooks/useStore';
import { bridge } from '../lib/bridge';
import { prWatchOn } from '../lib/prWatches';
import { Switch } from './Switch';
import { Button } from './ui/Button';

/** What Auto-fix is doing on a pull request, as one chat sees it. */
function autoFixWords(watch: PrWatch | undefined, appSessionId: string): string {
  const { autoFix, checks, reviewRequired } = watch ?? {};
  if (!autoFix) return 'Off';
  if (autoFix.appSessionId !== appSessionId) return 'On in another chat';
  if (autoFix.status === 'paused') return autoFix.pausedReason ?? 'Paused';
  if (autoFix.error) return autoFix.error;
  if (autoFix.status === 'fixing') return 'Working on it…';
  if (autoFix.once) return 'Wakes this chat when checks and reviews finish';
  if (autoFix.status === 'settling') return 'Waiting for checks and reviewers to finish';
  if (checks && !checks.pending && !checks.failed)
    return (
      (checks.passed ? 'Checks passed. ' : 'No checks ran. ') +
      (reviewRequired ? 'Review required' : 'Watching for new comments')
    );
  return 'Watching checks and review comments';
}

const PADDING = { panel: 'px-3 py-2', card: 'px-3', toolbar: undefined };

/** The one switch that has a chat fix a pull request's failing checks and review comments. */
export function AutoFixPr({
  appSessionId,
  pr,
  surface,
}: {
  appSessionId: string;
  pr: { url: string; number: number; state: string | undefined };
  surface: 'panel' | 'toolbar' | 'card';
}) {
  const watch = useStoreSelector((state) => prWatchOn(state.prWatches, pr.url));
  const autoFix = watch?.autoFix;
  if ((pr.state !== undefined && pr.state.toUpperCase() !== 'OPEN') || !githubPrUrl.test(pr.url))
    return null;
  const own = autoFix?.appSessionId === appSessionId ? autoFix : undefined;
  const words = autoFixWords(watch, appSessionId);
  const set = (mode: PrWatchMode, resetCap?: boolean) =>
    bridge.send({ type: 'pr_watch.set', appSessionId, mode, prUrl: pr.url, resetCap });
  return (
    <div className={PADDING[surface]}>
      <div className="no-drag flex min-h-control-sm items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="whitespace-nowrap text-label text-secondary">Auto-fix</div>
          {surface !== 'toolbar' && (
            <div className="text-caption tabular-nums text-muted" role="status">
              {autoFix ? words : 'Fixes failing checks and review comments'}
            </div>
          )}
        </div>
        {own?.status === 'paused' && (
          <Button variant="ghost" size="sm" onClick={() => set('fix', true)}>
            Resume
          </Button>
        )}
        <Switch
          label={`Auto-fix PR #${String(pr.number)}: ${words}`}
          checked={!!own && !own.once}
          onChange={(on) => set(on ? 'fix' : 'notify')}
        />
      </div>
    </div>
  );
}
