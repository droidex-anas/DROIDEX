import { readLibraryArtifact } from '../../../features/library/libraryClient';
import { openArtifact } from '../../../features/library/openedArtifact';

/** Opens something in your library over the chat; without a version, as it is now. */
export async function openFromLibrary(id: string, version?: number): Promise<void> {
  const { artifact } = await readLibraryArtifact(id, version);
  openArtifact({ artifact, draftKey: null });
}
