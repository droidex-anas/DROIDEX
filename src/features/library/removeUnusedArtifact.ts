import { docSessionOf } from '../../components/documents/docSession';
import type { AppState } from '../../hooks/useStore';
import { deleteLibraryArtifact, readLibraryArtifact } from './libraryClient';
import { libraryDocKey } from './libraryDocSource';
import { hasBeenStaged } from './stagedLibraryArtifacts';

/** What New calls a blank one until it is named. */
export const BLANK_TITLES = { doc: 'Untitled', table: 'Untitled sheet' } as const;

/**
 * Deletes a doc or sheet that was closed as blank as it was made, so starting
 * one and changing your mind leaves nothing behind. Any doubt keeps it:
 * deleting is for good.
 */
export async function removeUnusedArtifact(id: string, getState: () => AppState): Promise<void> {
  // Words typed just before the close are saved before it is judged.
  const saved = await (docSessionOf(libraryDocKey(id))?.flush() ?? true);
  if (!saved) return;
  try {
    const { artifact, content } = await readLibraryArtifact(id);
    const untouched =
      artifact.id === id &&
      (artifact.kind === 'doc' || artifact.kind === 'table') &&
      artifact.authorKind === 'user' &&
      artifact.title === BLANK_TITLES[artifact.kind] &&
      content === '' &&
      artifact.versionCount === 1 &&
      artifact.tags.length === 0 &&
      !artifact.pinned &&
      !artifact.archived &&
      !artifact.sourcePath;
    // An agent may have been asked to fill in one that was added to a chat.
    if (!untouched || hasBeenStaged(id) || isInUse(id, getState())) return;
    await deleteLibraryArtifact(id);
  } catch {
    // It stays in the Library, where it can be deleted by hand.
  }
}

function isInUse(id: string, state: AppState): boolean {
  return (
    docSessionOf(libraryDocKey(id))?.getState().dirty === true ||
    Object.values(state.utilityPanels).some((panel) =>
      panel.tabs.some((tab) => tab.artifactId === id),
    )
  );
}
