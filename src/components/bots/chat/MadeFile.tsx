import type { BotFileRef } from '@droidex/protocol';
import { ArtifactThumbnailStage } from '../../../features/library/ArtifactCard';
import { useLibrary } from '../../../features/library/useLibrary';
import { openFile } from './FilesTab';

/** Something a job made, as a small picture of it. Pressing it opens it. */
export function MadeFile({ made }: { made: Extract<BotFileRef, { kind: 'library' }> }) {
  const { snapshot, objectUrl } = useLibrary();
  const artifact = snapshot?.artifacts.find(({ id }) => id === made.artifactId);
  if (!artifact) return null;
  return (
    <button
      type="button"
      onClick={() => {
        void openFile(made);
      }}
      className="block w-56 max-w-full overflow-hidden rounded-lg bg-surface text-left shadow-sm transition-shadow duration-quick ease-out hover:shadow-md"
    >
      <span className="block truncate px-3 pt-2.5 text-label text-primary">{artifact.title}</span>
      <span className="relative block h-20">
        <ArtifactThumbnailStage
          artifact={artifact}
          objectUrl={objectUrl(artifact.id, { version: made.version })}
        />
      </span>
    </button>
  );
}
