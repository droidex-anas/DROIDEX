import { useRef } from 'react';
import { DesignCanvasFilled } from '@droidex/icons';
import { AttachmentCard } from '../../components/composer/AttachmentCard';
import { ImageChip } from '../../components/composer/ImageChip';
import { useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { composerDraftKey } from '../composer-drafts/composerDrafts';
import { activeDraftTileId } from '../tabs/tabNavigation';
import { artifactFilename } from './artifactFilename';
import { CanvasCard } from './CanvasCard';
import { sentArtifactVersion, type ParsedLibraryArtifactRef } from './libraryArtifactTags';
import { readLibraryArtifact } from './libraryClient';
import { LibraryCardPreview } from './LibraryCardPreview';
import { useLibraryObjectUrl } from './useLibrary';
import { useOpenArtifact } from './useOpenArtifact';

/**
 * A Library file on a sent message, or several designs of one canvas, on the
 * card it wore in the composer. The card shows the version that was sent;
 * opening it shows the file as it is now, or the first design still in Library.
 */
export function ChatArtifactCard({ items }: { items: readonly ParsedLibraryArtifactRef[] }) {
  const [item] = items;
  const activeDraftKey = useStoreSelector((state) =>
    composerDraftKey(state.activeAppSessionId, activeDraftTileId(state)),
  );
  const objectUrl = useLibraryObjectUrl();
  const openArtifact = useOpenArtifact();
  const opening = useRef(false);

  const open = async () => {
    if (opening.current) return;
    opening.current = true;
    let failure: unknown;
    try {
      for (const { id } of items) {
        try {
          const { artifact } = await readLibraryArtifact(id);
          openArtifact({ artifact, draftKey: activeDraftKey });
          return;
        } catch (cause) {
          failure ??= cause;
        }
      }
      toast.error(failure instanceof Error ? failure.message : `Could not open ${item.title}.`);
    } finally {
      opening.current = false;
    }
  };

  if (items.length > 1 && item.canvasId)
    return (
      <CanvasCard
        canvasId={item.canvasId}
        name={items.find(({ canvasName }) => canvasName)?.canvasName}
        designs={items.map(({ title }) => title)}
        onOpen={() => void open()}
      />
    );

  if (item.kind === 'image')
    return (
      <ImageChip
        src={objectUrl(item.id, { version: sentArtifactVersion(item) })}
        name={item.title}
        onOpen={() => void open()}
      />
    );

  const fileName = artifactFilename({ ...item, ext: item.ext ?? '' });
  return (
    <AttachmentCard
      name={item.title}
      iconName={fileName}
      icon={item.kind === 'design' ? DesignCanvasFilled : undefined}
      title={`View ${item.title}`}
      preview={
        <LibraryCardPreview
          id={item.id}
          version={sentArtifactVersion(item)}
          kind={item.kind}
          fileName={fileName}
          excerpt={item.excerpt}
        />
      }
      onOpen={() => void open()}
    />
  );
}
