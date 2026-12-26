import { MAX_LIBRARY_TEXT_BYTES, type ArtifactContentResponse } from '@droidex/protocol';
import type { DocCopy, DocSource } from '../../components/documents/docSession';
import { readLibraryArtifact, updateLibraryArtifact } from './libraryClient';
import { refreshStagedLibraryArtifact } from './stagedLibraryArtifacts';

export const libraryDocKey = (id: string) => `library:${id}`;

export function libraryDocCopy({ artifact, version, content }: ArtifactContentResponse): DocCopy {
  const text = (content ?? '').replace(/\r\n?/g, '\n');
  return { title: artifact.title, text, stamp: String(version), editable: true };
}

// A cut copy taken in as the whole document would be saved over it.
async function readWhole(id: string): Promise<ArtifactContentResponse> {
  const detail = await readLibraryArtifact(id);
  if (detail.truncated) throw new Error('This doc is too large to edit here.');
  return detail;
}

export function libraryDocSource(id: string): DocSource {
  return {
    read: async () => libraryDocCopy(await readWhole(id)),
    write: async ({ title, text }, base) => {
      if (new Blob([text]).size > MAX_LIBRARY_TEXT_BYTES)
        throw new Error('This doc is too large to save.');
      await updateLibraryArtifact({
        id,
        // Sent only when changed: another one may have been given since.
        ...(title !== base.title && { title }),
        ...(text !== base.text && { content: text, baseVersion: Number(base.stamp) }),
      });
      const saved = await readWhole(id);
      refreshStagedLibraryArtifact(saved);
      return libraryDocCopy(saved);
    },
  };
}
