import { lazy, Suspense, useId } from 'react';
import { AppBlockErrorFallback } from './AppBlockErrorFallback';
import { AppLoadingSurface } from './AppLoadingSurface';
import { named } from '../lib/lazyNamed';

// Apps are rare in a transcript, so the frame, its document, and its runtime
// load with the first one instead of on the entry. The drawing loads with them,
// so an App takes its place at once when it is complete.
const AppFrame = lazy(named(() => import('./AppBlockFrame'), 'AppFrame'));

export function AppBlock({
  source,
  isBuilding = false,
  isCutOff = false,
}: {
  source: string;
  isBuilding?: boolean;
  // The stored source lost its closing fence, so this App can never run. It
  // outranks every other state: incomplete source must not execute.
  isCutOff?: boolean;
}) {
  const instanceId = useId();

  if (isCutOff) {
    return (
      <AppBlockErrorFallback
        message="Saved history kept only part of this App's source."
        source={source}
      />
    );
  }

  const progress = (
    <AppLoadingSurface
      title={isBuilding ? 'Building interactive app' : 'Starting interactive app'}
    />
  );
  return (
    // The row under the App, for its full screen button, is most of the gap below it.
    <div className="-mb-3 mt-3 min-w-0">
      <Suspense fallback={progress}>
        <AppFrame source={source} isBuilding={isBuilding} instanceId={instanceId} />
        {isBuilding && progress}
      </Suspense>
    </div>
  );
}
