import type { PrAutoFixWatch } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { shownPullRequest } from '../../lib/shownPullRequest';
import { backgroundWatch, droidWatches } from './backgroundActivity';

/* Beside the last reply of a chat with work going on after its turn: processes
   its commands left running, or Auto-fix or Droid's own auto-fix watching its
   pull requests, whose cards moved from the chat to the Background tab. Opens
   that tab. */
export function BackgroundLine({ appSessionId }: { appSessionId: string }) {
  const dispatch = useStoreDispatch();
  const { count, watch, droid, metadata } = useStoreSelector(
    (state) => ({
      count: Object.hasOwn(state.agentProcesses, appSessionId)
        ? state.agentProcesses[appSessionId].length
        : 0,
      watch: backgroundWatch(state, appSessionId),
      // A string, so a streamed token that changes nothing re-renders nothing.
      droid: droidWatches(state, appSessionId)
        .map((update) => `#${String(update.number)}`)
        .join(', '),
      metadata: state.chatMetadata[appSessionId],
    }),
    shallowEqual,
  );
  const words: string[] = [];
  if (droid) words.push(`Droid watching ${droid}`);
  const pr = watch && shownPullRequest(watch.prUrl, metadata, watch)?.pr;
  if (watch && pr) words.push(`Auto-fix ${autoFixDoing(watch.status)} #${String(pr.number)}`);
  if (count > 0) words.push(`${String(count)} background ${count === 1 ? 'process' : 'processes'}`);
  if (words.length === 0) return null;
  const label = words.join(' · ');
  return (
    <Button
      variant="ghost"
      size="sm"
      data-testid="background-line"
      aria-label={`${label}. Open the Background tab`}
      onClick={() => {
        dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'background', appSessionId });
      }}
      className="ml-1 min-w-0 text-muted"
    >
      <span className="tabular-nums animate-breathe motion-reduce:animate-none">{label}</span>
    </Button>
  );
}

// A watch that failed to read the PR keeps trying, and says so.
function autoFixDoing(status: PrAutoFixWatch['status']) {
  if (status === 'error') return 'retrying';
  return status === 'fixing' || status === 'paused' ? status : 'watching';
}
