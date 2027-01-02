import { lazy } from 'react';
import { toast } from '../../lib/toast';
import { LazyBoundary } from './LazyBoundary';
import type { SheetProps } from './Sheet';
import { named } from '../../lib/lazyNamed';

export const loadSheet = named(() => import('./Sheet'), 'Sheet');

const LazySheetInner = lazy(loadSheet);

/**
 * The bottom Sheet with its chunk outside the entry: phones preload it at
 * startup, so by the first menu or dialog it is already here; a desktop
 * window only pays for it if it narrows into the phone arrangement and opens
 * one. Until the chunk arrives the fallback keeps the trigger's page in view;
 * a rejected chunk stays inside the boundary rather than unmounting the app.
 */
export function LazySheet(props: SheetProps) {
  return (
    <LazyBoundary
      error={null}
      loading={null}
      onError={() => {
        toast.error('The sheet could not be loaded. Reload the window to retry.');
      }}
    >
      <LazySheetInner {...props} />
    </LazyBoundary>
  );
}
