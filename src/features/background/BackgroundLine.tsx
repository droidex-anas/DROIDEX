import type { PrWatch } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { useStoreDispatch, useStoreSelector, type AppState } from '../../hooks/useStore';
import { backgroundWatches, droidWatches } from './backgroundActivity';

/* Beside the last reply of a chat with work going on after its turn: processes
   its commands left running, or Auto-fix or Droid's own auto-fix on its pull
   requests. Opens the Background tab, which lists them. */
export function BackgroundLine({ appSessionId }: { appSessionId: string }) {
  const dispatch = useStoreDispatch();
  // A string, so a streamed token that changes nothing re-renders nothing.
  const label = useStoreSelector((state) => backgroundWords(state, appSessionId));
  if (!label) return null;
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

function backgroundWords(state: AppState, appSessionId: string): string {
  const droid = droidWatches(state, appSessionId).map(({ number }) => `#${String(number)}`);
  const count = Object.hasOwn(state.agentProcesses, appSessionId)
    ? state.agentProcesses[appSessionId].length
    : 0;
  return [
    ...(droid.length > 0 ? [`Droid watching ${droid.join(', ')}`] : []),
    ...backgroundWatches(state, appSessionId).map(
      ({ autoFix, prNumber }) => `Auto-fix ${autoFixDoing(autoFix)} #${String(prNumber)}`,
    ),
    ...(count > 0 ? [`${String(count)} background ${count === 1 ? 'process' : 'processes'}`] : []),
  ].join(' · ');
}

function autoFixDoing(autoFix: PrWatch['autoFix']): string {
  return autoFix?.status === 'fixing' || autoFix?.status === 'paused' ? autoFix.status : 'watching';
}
