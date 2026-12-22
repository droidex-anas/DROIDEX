import { lazy, Suspense } from 'react';
import { useOpenedArtifact } from './openedArtifact';

const LazyArtifactViewerDialog = lazy(async () => {
  const { ArtifactViewerDialog } = await import('./ArtifactViewerDialog');
  return { default: ArtifactViewerDialog };
});

/* The app's one full-size viewer. It sits at the root rather than in the chat
   card, chip or panel that opened it, so those can go without taking unsaved
   edits along. */
export function ArtifactViewer() {
  const opened = useOpenedArtifact();
  if (!opened) return null;
  return (
    <Suspense fallback={null}>
      <LazyArtifactViewerDialog key={opened.artifact.id} opened={opened} />
    </Suspense>
  );
}
