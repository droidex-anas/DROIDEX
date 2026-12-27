import { artifactFilename, untitledExt } from './artifactFilename';
import type { ArtifactKind, ArtifactRecord } from '@droidex/protocol';

export interface ParsedLibraryArtifactRef {
  id: string;
  kind: ArtifactKind;
  title: string;
  version: string;
  /** Its extension, when its title and kind do not already say it. */
  ext?: string;
  canvasId?: string;
  canvasName?: string;
  frameId?: string;
  /** How the file began when it was sent. */
  excerpt: string;
}

const ARTIFACT_BLOCK_RE = /<library-artifact\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/library-artifact>)/g;
const ATTR_RE = /(\w+)="([^"]*)"/g;
const VALID_KINDS = new Set<ArtifactKind>(['doc', 'table', 'image', 'design', 'file', 'change']);

const EXCERPT_CHARS = 2_000;

/** What a prompt that is only Library files says to the agent; the user never typed it. */
export function libraryOnlyPrompt(count: number): string {
  return `Please review and work with the attached Library artifact${count === 1 ? '' : 's'}.`;
}

/**
 * An artifact as a message carries it: with its text, or where to read it whole
 * for an agent that opens files. extractLibraryArtifactTags reads it back.
 */
export function libraryArtifactTag({
  artifact,
  version = artifact.currentVersion,
  content = artifact.previewText,
  path,
  canvasName,
}: {
  artifact: ArtifactRecord;
  version?: number;
  content?: string;
  path?: string;
  canvasName?: string;
}): string {
  const attrs = [
    `id="${artifact.id}"`,
    `kind="${artifact.kind}"`,
    `title="${attributeText(artifact.title)}"`,
    `version="v${String(version)}"`,
    ...(artifactFilename(artifact) === artifactFilename({ ...artifact, ext: '' })
      ? []
      : [`ext="${untitledExt(artifact)}"`]),
    ...(artifact.designLink
      ? [
          ...(canvasName ? [`canvas="${attributeText(canvasName)}"`] : []),
          `canvasId="${artifact.designLink.canvasId}"`,
          `frameId="${artifact.designLink.frameId}"`,
        ]
      : []),
    ...(path ? [`path="${path}"`] : []),
  ].join(' ');
  // A design's words are its source, which its path leads to.
  const text = path || artifact.designLink ? '' : content.trim();
  const excerpt = text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS)}\n…` : text;
  return excerpt
    ? `<library-artifact ${attrs}>\n${excerpt}\n</library-artifact>`
    : `<library-artifact ${attrs} />`;
}

/** A quote or a bracket in a name would end the tag early. */
function attributeText(name: string): string {
  return name.replaceAll('"', "'").replaceAll('<', '‹').replaceAll('>', '›');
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
  const stripped = text.replace(ARTIFACT_BLOCK_RE, (_match, rawAttrs: string, body?: string) => {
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
        excerpt: (body ?? '').trim(),
        ...(attrs.ext ? { ext: attrs.ext } : {}),
        ...(attrs.canvasId ? { canvasId: attrs.canvasId } : {}),
        ...(attrs.canvas ? { canvasName: attrs.canvas } : {}),
        ...(attrs.frameId ? { frameId: attrs.frameId } : {}),
      });
    }
    return '';
  });
  const cleanText = stripped.replace(/\n{3,}/g, '\n\n').trim();
  return {
    artifacts,
    cleanText: cleanText === libraryOnlyPrompt(artifacts.length) ? '' : cleanText,
  };
}

export function sentArtifactVersion(ref: ParsedLibraryArtifactRef): number {
  return Number(ref.version.replace(/^v/, ''));
}
