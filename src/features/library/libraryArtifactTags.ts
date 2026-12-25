import type { ArtifactKind } from '@droidex/protocol';
import { libraryOnlyPrompt } from './stagedLibraryArtifacts';

export interface ParsedLibraryArtifactRef {
  id: string;
  kind: ArtifactKind;
  title: string;
  version: string;
  /** Its extension, when its title and kind do not already say it. */
  ext?: string;
  canvasId?: string;
  frameId?: string;
  /** How the file began when it was sent. */
  excerpt: string;
}

const ARTIFACT_BLOCK_RE = /<library-artifact\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/library-artifact>)/g;
const ATTR_RE = /(\w+)="([^"]*)"/g;
const VALID_KINDS = new Set<ArtifactKind>(['doc', 'table', 'image', 'design', 'file', 'change']);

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
