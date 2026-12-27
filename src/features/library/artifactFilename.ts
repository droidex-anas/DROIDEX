import type { ArtifactKind, ArtifactRecord } from '@droidex/protocol';

const DEFAULT_EXT: Partial<Record<ArtifactKind, string>> = {
  doc: '.md',
  table: '.csv',
  image: '.png',
};

type NamedArtifact = Pick<ArtifactRecord, 'kind' | 'title' | 'ext'>;

/** The artifact's extension, with its dot, when its title does not already end in it. A design is no file, so it has none. */
export function untitledExt(artifact: NamedArtifact): string {
  if (artifact.kind === 'design') return '';
  const ext = artifact.ext.replace(/^\./, '').trim().toLowerCase();
  return ext && !artifact.title.toLowerCase().endsWith(`.${ext}`) ? `.${ext}` : '';
}

/** The title as a file's name, which its type icon is chosen by. */
export function artifactFilename(artifact: NamedArtifact): string {
  const ext = untitledExt(artifact);
  if (ext || artifact.title.includes('.')) return artifact.title + ext;
  return artifact.title + (DEFAULT_EXT[artifact.kind] ?? '');
}
