import type { LibraryService } from '../library/LibraryService.js';
import type { BotService } from './BotService.js';

type OutputReader = Pick<LibraryService, 'readArtifact'>;

export interface OutputInput {
  artifactId: string;
  version: number;
}

/** Reads an exact Library version, which an archived or missing output no longer has. */
export function readVersion(library: OutputReader, artifactId: string, version: number) {
  const result = library.readArtifact(artifactId, version);
  if (result.artifact.id !== artifactId || result.artifact.archived || result.version !== version)
    throw new Error('That exact Library output is unavailable.');
  return result;
}

/** `artifact_read`: any output that Bot's work saved, and nothing else in the Library. */
export function readOutput(
  service: Pick<BotService, 'peek'>,
  library: OutputReader | undefined,
  { artifactId, version }: OutputInput,
) {
  if (!library) throw new Error('Library is unavailable here.');
  const isBots = service.peek(({ outputs }) =>
    outputs.some(
      ({ ref }) =>
        ref.kind === 'library' && ref.artifactId === artifactId && ref.version === version,
    ),
  );
  if (!isBots)
    throw new Error(
      `Bot's work saved no version ${String(version)} of ${artifactId}. Outputs are listed with their commitment.`,
    );
  const { artifact, content, truncated } = readVersion(library, artifactId, version);
  const { title, kind } = artifact;
  return { artifactId, version, title, kind, content, truncated };
}
