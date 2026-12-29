interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  children?: MarkdownNode[];
}

// A tag never closed ends at its own `>`, so it takes none of the words after it.
const VIDEO_TAGS = /<video(?=[\s>])[^>]*>(?:(?:(?!<video[\s>])[\s\S])*?<\/video\s*>)?/gi;

// Anywhere else, a cell or a heading included, HTML stands among words.
const BLOCK_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

const ATTRIBUTES = /\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function attribute(tag: string, name: string): string | undefined {
  const match = [...tag.matchAll(ATTRIBUTES)].find(([, key]) => key.toLowerCase() === name);
  return match?.[2] ?? match?.[3];
}

function videoImage(tag: string): MarkdownNode | null {
  const url = attribute(tag, 'src');
  if (!url) return null;
  return { type: 'image', url, alt: attribute(tag, 'label') ?? attribute(tag, 'title') ?? '' };
}

// In a paragraph the tag and its close are separate nodes, with whatever stands between them.
function readInlineVideos(children: MarkdownNode[]): void {
  for (let index = 0; index < children.length; index++) {
    const { type, value = '' } = children[index];
    if (type !== 'html' || !/^<video[\s>]/i.test(value)) continue;
    const next = children.findIndex(
      (node, at) => at > index && node.type === 'html' && /^<\/?video[\s>]/i.test(node.value ?? ''),
    );
    const last = next !== -1 && children[next].value?.startsWith('</') ? next : index;
    const tag = children
      .slice(index, last + 1)
      .map((node) => node.value ?? '')
      .join('');
    const image = videoImage(tag);
    if (image) children.splice(index, last - index + 1, image);
  }
}

// A tag on lines of its own is one HTML block, which may hold several.
function blockVideos({ type, value = '' }: MarkdownNode): MarkdownNode | null {
  if (type !== 'html' || value.replace(VIDEO_TAGS, '').trim()) return null;
  const images = (value.match(VIDEO_TAGS) ?? []).map(videoImage).filter((image) => image !== null);
  return images.length > 0 ? { type: 'paragraph', children: images } : null;
}

function readVideos(parent: MarkdownNode): void {
  const { children } = parent;
  if (!children) return;
  for (const child of children) readVideos(child);
  if (BLOCK_PARENTS.has(parent.type)) {
    parent.children = children.map((child) => blockVideos(child) ?? child);
  } else readInlineVideos(children);
}

/**
 * Reads the `<video src label>` tags agents write as the markdown `![label](src)`
 * they stand for. Any other HTML stays text.
 */
export function remarkVideoTags() {
  return readVideos;
}
