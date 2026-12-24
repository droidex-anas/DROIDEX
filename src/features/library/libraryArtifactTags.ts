import type { ArtifactKind, ArtifactRecord } from '@droidex/protocol';

export interface ParsedLibraryArtifactRef {
  id: string;
  kind: ArtifactKind;
  title: string;
  version: string;
  canvasId?: string;
  frameId?: string;
}

const ARTIFACT_BLOCK_RE = /<library-artifact\s+([^>]*?)(?:\/>|>[\s\S]*?<\/library-artifact>)/g;
const ATTR_RE = /(\w+)="([^"]*)"/g;
const VALID_KINDS = new Set<ArtifactKind>(['doc', 'table', 'image', 'design', 'file', 'change']);

const EXCERPT_CHARS = 2_000;

/**
 * An artifact as a message carries it: with its text, or where to read it whole
 * for an agent that opens files. extractLibraryArtifactTags reads it back.
 */
export function libraryArtifactTag({
  artifact,
  content = artifact.previewText,
  path,
}: {
  artifact: ArtifactRecord;
  content?: string;
  path?: string;
}): string {
  // A quote or a bracket in the title would end the tag early.
  const title = artifact.title.replaceAll('"', "'").replaceAll('<', '‹').replaceAll('>', '›');
  const attrs = [
    `id="${artifact.id}"`,
    `kind="${artifact.kind}"`,
    `title="${title}"`,
    `version="v${String(artifact.currentVersion)}"`,
    ...(artifact.designLink
      ? [`canvasId="${artifact.designLink.canvasId}"`, `frameId="${artifact.designLink.frameId}"`]
      : []),
    ...(path ? [`path="${path}"`] : []),
  ].join(' ');
  const text = path ? '' : content.trim();
  const excerpt = text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS)}\n…` : text;
  return excerpt
    ? `<library-artifact ${attrs}>\n${excerpt}\n</library-artifact>`
    : `<library-artifact ${attrs} />`;
}

/** Extracts `<library-artifact ...>` blocks from a user message so they render as rich cards. */
export function extractLibraryArtifactTags(text: string): {
  artifacts: ParsedLibraryArtifactRef[];
  cleanText: string;
} {
  if (!text.includes('<library-artifact')) {
    return { artifacts: [], cleanText: text };
  }
  const artifacts: ParsedLibraryArtifactRef[] = [];
  const seenIds = new Set<string>();
  const stripped = text.replace(ARTIFACT_BLOCK_RE, (_match, rawAttrs: string) => {
    const attrs: Record<string, string | undefined> = {};
    let m: RegExpExecArray | null;
    ATTR_RE.lastIndex = 0;
    while ((m = ATTR_RE.exec(rawAttrs)) !== null) {
      attrs[m[1]] = m[2];
    }
    const id = (attrs.id ?? '').trim();
    if (id && !seenIds.has(id)) {
      seenIds.add(id);
      const rawKind = attrs.kind as ArtifactKind | undefined;
      const titleText = (attrs.title ?? '').trim();
      const versionText = (attrs.version ?? '').trim();
      artifacts.push({
        id,
        kind: rawKind && VALID_KINDS.has(rawKind) ? rawKind : 'doc',
        title: titleText || 'Library artifact',
        version: versionText || 'v1',
        ...(attrs.canvasId ? { canvasId: attrs.canvasId } : {}),
        ...(attrs.frameId ? { frameId: attrs.frameId } : {}),
      });
    }
    return '';
  });
  return {
    artifacts,
    cleanText: stripped.replace(/\n{3,}/g, '\n\n').trim(),
  };
}
