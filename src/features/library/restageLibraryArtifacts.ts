import { toast } from '../../lib/toast';
import { sentArtifactVersion, type ParsedLibraryArtifactRef } from './libraryArtifactTags';
import { readLibraryArtifact } from './libraryClient';
import { stageLibraryArtifacts, type StagedLibraryArtifact } from './stagedLibraryArtifacts';

/** Puts a returned prompt's Library files back on the draft at the versions it carried. */
export async function restageLibraryArtifacts(
  draftKey: string,
  refs: readonly ParsedLibraryArtifactRef[],
): Promise<void> {
  const reads = await Promise.allSettled(
    refs.map(async (ref): Promise<StagedLibraryArtifact> => {
      const version = sentArtifactVersion(ref);
      const { artifact } = await readLibraryArtifact(ref.id, version);
      return { artifact, version, canvasName: ref.canvasName };
    }),
  );
  stageLibraryArtifacts(
    draftKey,
    reads.flatMap((read) => (read.status === 'fulfilled' ? [read.value] : [])),
  );
  const lost = refs.filter((_, index) => reads[index].status === 'rejected');
  if (lost.length > 0) {
    toast.error(
      `No longer in Library, so not attached again: ${lost.map((ref) => ref.title).join(', ')}.`,
    );
  }
}
