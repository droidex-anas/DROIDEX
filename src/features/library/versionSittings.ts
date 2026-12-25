import type { ArtifactVersionRecord } from '@droidex/protocol';

const SITTING_MS = 10 * 60 * 1000;

/**
 * The versions worth listing, newest first. Writing saves many in a row, so
 * the user's own that follow each other closely show as the last of them.
 */
export function versionSittings(
  versions: readonly ArtifactVersionRecord[],
): ArtifactVersionRecord[] {
  return versions.filter((version, index) => {
    if (index === 0) return true;
    const newer = versions[index - 1];
    return (
      version.authorKind !== 'user' ||
      newer.authorKind !== 'user' ||
      version.version === 1 ||
      newer.createdAt - version.createdAt > SITTING_MS
    );
  });
}
