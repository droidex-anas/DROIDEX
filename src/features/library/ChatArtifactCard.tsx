import { useRef } from 'react';
import { AttachmentCard } from '../../components/composer/AttachmentCard';
import { ImageChip } from '../../components/composer/ImageChip';
import { useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { composerDraftKey } from '../composer-drafts/composerDrafts';
import { activeDraftTileId } from '../tabs/tabNavigation';
import { artifactFilename } from './artifactFilename';
import { sentArtifactVersion, type ParsedLibraryArtifactRef } from './libraryArtifactTags';
import { readLibraryArtifact } from './libraryClient';
import { LibraryCardPreview } from './LibraryCardPreview';
import { useLibraryObjectUrl } from './useLibrary';
import { useOpenArtifact } from './useOpenArtifact';

/**
 * A Library file on a sent message, on the card it wore in the composer. The
 * card shows the version that was sent; opening it shows the file as it is now.
 */
export function ChatArtifactCard({ item }: { item: ParsedLibraryArtifactRef }) {
  const activeDraftKey = useStoreSelector((state) =>
    composerDraftKey(state.activeAppSessionId, activeDraftTileId(state)),
  );
  const objectUrl = useLibraryObjectUrl();
  const openArtifact = useOpenArtifact();
  const opening = useRef(false);

  const open = async () => {
    if (opening.current) return;
    opening.current = true;
    try {
      const { artifact } = await readLibraryArtifact(item.id);
      openArtifact({ artifact, draftKey: activeDraftKey });
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : `Could not open ${item.title}.`);
    } finally {
      opening.current = false;
    }
  };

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
      title={`View ${item.title}`}
      preview={
        <LibraryCardPreview
          id={item.id}
          version={sentArtifactVersion(item)}
          kind={item.kind}
          fileName={fileName}
          excerpt={item.excerpt}
          canvasId={item.canvasId}
        />
      }
      onOpen={() => void open()}
    />
  );
}
