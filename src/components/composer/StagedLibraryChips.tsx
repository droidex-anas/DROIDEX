import { useEffect, useRef } from 'react';
import { DesignCanvasFilled } from '@droidex/icons';
import { artifactFilename } from '../../features/library/artifactFilename';
import { CanvasCard } from '../../features/library/CanvasCard';
import { groupByCanvas } from '../../features/library/groupByCanvas';
import { LibraryCardPreview } from '../../features/library/LibraryCardPreview';
import { readLibraryArtifact } from '../../features/library/libraryClient';
import {
  pinnedArtifactVersion,
  removeStagedLibraryArtifact,
  setStagedLibraryArtifactErrors,
  type StagedLibraryArtifact,
} from '../../features/library/stagedLibraryArtifacts';
import { useLibraryObjectUrl } from '../../features/library/useLibrary';
import { useOpenArtifact } from '../../features/library/useOpenArtifact';
import { toast } from '../../lib/toast';
import { AttachmentCard } from './AttachmentCard';
import { ImageChip } from './ImageChip';

export default function StagedLibraryChips({
  draftKey,
  items,
}: {
  draftKey: string;
  items: readonly StagedLibraryArtifact[];
}) {
  const objectUrl = useLibraryObjectUrl();
  const openArtifact = useOpenArtifact();
  // The draft on screen, so a file read for one the user has left never opens over another.
  const shownDraft = useRef<string>(null);
  useEffect(() => {
    shownDraft.current = draftKey;
    return () => {
      shownDraft.current = null;
    };
  }, [draftKey]);

  const openItem = async (item: StagedLibraryArtifact) => {
    try {
      const attached = pinnedArtifactVersion(item);
      const { artifact } = await readLibraryArtifact(item.artifact.id, attached);
      if (shownDraft.current !== draftKey) return;
      openArtifact({ artifact, draftKey });
      if (artifact.currentVersion !== attached) {
        toast.info(
          'This file changed after you attached it. Your message still sends the older copy.',
        );
      }
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : `"${item.artifact.title}" is no longer available in Library.`;
      const errors = new Map([[item.artifact.id, message]]);
      for (const { artifact, missingReason } of items)
        if (missingReason && artifact.id !== item.artifact.id)
          errors.set(artifact.id, missingReason);
      setStagedLibraryArtifactErrors(draftKey, errors);
      toast.error(message);
    }
  };

  return (
    <>
      {groupByCanvas(items, ({ artifact }) => artifact.designLink?.canvasId).map((group) => {
        // The one that needs the user leads its canvas's card.
        const item = group.find((staged) => staged.missingReason) ?? group[0];
        const { artifact, missingReason } = item;
        const status = missingReason ? (
          <span className="block truncate text-caption text-danger">Missing from Library</span>
        ) : undefined;
        const remove = () => {
          for (const staged of group) removeStagedLibraryArtifact(draftKey, staged.artifact.id);
        };
        const open = () => {
          void openItem(group.find((staged) => !staged.missingReason) ?? item);
        };
        if (group.length > 1 && artifact.designLink) {
          return (
            <CanvasCard
              key={artifact.designLink.canvasId}
              canvasId={artifact.designLink.canvasId}
              name={group.find((staged) => staged.canvasName)?.canvasName}
              designs={group.map((staged) => staged.artifact.title)}
              problem={missingReason}
              status={status}
              onOpen={open}
              onRemove={remove}
            />
          );
        }
        if (artifact.kind === 'image') {
          const src = objectUrl(artifact.id, { version: pinnedArtifactVersion(item) });
          return (
            <ImageChip
              key={artifact.id}
              src={src}
              name={artifact.title}
              error={missingReason}
              removeTitle={`Remove ${artifact.title}`}
              onOpen={open}
              onRemove={remove}
            />
          );
        }
        const fileName = artifactFilename(artifact);
        return (
          <AttachmentCard
            key={artifact.id}
            name={artifact.title}
            iconName={fileName}
            icon={artifact.kind === 'design' ? DesignCanvasFilled : undefined}
            title={missingReason ?? `View ${artifact.title}`}
            removeTitle={`Remove ${artifact.title}`}
            preview={
              <LibraryCardPreview
                id={artifact.id}
                version={pinnedArtifactVersion(item)}
                kind={artifact.kind}
                fileName={fileName}
                excerpt={artifact.previewText}
              />
            }
            status={status}
            onOpen={open}
            onRemove={remove}
          />
        );
      })}
    </>
  );
}
