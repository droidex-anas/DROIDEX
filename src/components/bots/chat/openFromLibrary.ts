import { readLibraryArtifact } from '../../../features/library/libraryClient';
import { openArtifact } from '../../../features/library/openedArtifact';
import { addFromLibrary, CHAT_DRAFT } from './draft';

/** Opens something in your library over the chat, as it is now, and says which version that is. */
export async function openFromLibrary(id: string): Promise<number> {
  const { artifact } = await readLibraryArtifact(id);
  openArtifact({
    artifact,
    draftKey: null,
    onAddToChat: () => addFromLibrary(CHAT_DRAFT, id),
  });
  return artifact.currentVersion;
}
