import { lazy, Suspense } from 'react';
import { CircleAlert } from '@droidex/icons';
import { named } from '../lib/lazyNamed';

const AppBlockRepair = lazy(named(() => import('./AppBlockRepair'), 'AppBlockRepair'));

export function AppBlockErrorFallback({ message, source }: { message: string; source: string }) {
  return (
    <div role="alert" className="my-3 rounded-lg bg-surface p-4 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="mt-px flex size-control-sm shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning">
          <CircleAlert aria-hidden="true" className="size-icon-md" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body-strong text-balance leading-7 text-primary">
            This visualization didn’t load
          </p>
          <p className="text-body text-secondary">
            It stopped with an error before anything could be drawn.
          </p>
          <p className="mt-3 max-h-24 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-elevated px-3 py-2 font-mono text-code-sm text-secondary">
            {message}
          </p>
          <Suspense fallback={null}>
            <AppBlockRepair source={source} message={message} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
