import { lazy, Suspense } from 'react';
import type { SheetProps } from './Sheet';

export const loadSheet = () => import('./Sheet');

const LazySheetInner = lazy(() => loadSheet().then((module) => ({ default: module.Sheet })));

/**
 * The bottom Sheet with its chunk outside the entry: phones preload it at
 * startup, so by the first menu or dialog it is already here; a desktop
 * window only pays for it if it narrows into the phone arrangement and opens
 * one. Until the chunk arrives the fallback keeps the trigger's page in view.
 */
export function LazySheet(props: SheetProps) {
  return (
    <Suspense fallback={null}>
      <LazySheetInner {...props} />
    </Suspense>
  );
}
