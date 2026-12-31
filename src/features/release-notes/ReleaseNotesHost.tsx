import { lazy } from 'react';
import { LazyBoundary } from '../../components/ui/LazyBoundary';
import { toast } from '../../lib/toast';
import { setReleaseNotesOpen, useReleaseNotesOpen } from './releaseNotesOpen';

const LazyReleaseNotes = lazy(() => import('./ReleaseNotes'));

/** The release notes, over whatever you were doing. */
export function ReleaseNotesHost() {
  if (!useReleaseNotesOpen()) return null;
  return (
    <LazyBoundary
      onError={() => {
        setReleaseNotesOpen(false);
        toast.error('The release notes could not be loaded. Reload the window to retry.');
      }}
    >
      <LazyReleaseNotes />
    </LazyBoundary>
  );
}
