import { isVideoPath } from './localImage';

interface MarkdownNode {
  type: string;
  url?: string;
  value?: string;
  children?: MarkdownNode[];
  data?: { hProperties?: Record<string, unknown> };
}

/** Set on a picture written among words, which the chat shows small. */
export const AMONG_WORDS = 'data-among-words';

const isWords = (node: MarkdownNode) =>
  node.type !== 'image' && node.type !== 'break' && Boolean(node.children ?? node.value?.trim());

function isImageOnlyParagraph(node: MarkdownNode): boolean {
  const children = node.children ?? [];
  return (
    node.type === 'paragraph' &&
    children.some((child) => child.type === 'image') &&
    !children.some((child) => isWords(child) || isVideoPath(child.url ?? ''))
  );
}

function joinRuns(parent: MarkdownNode): void {
  const children = parent.children;
  if (!children) return;
  for (const child of children) joinRuns(child);
  if (parent.type === 'paragraph') markPicturesAmongWords(children);
  for (let index = children.length - 1; index > 0; index--) {
    const previous = children[index - 1];
    const current = children[index];
    if (!isImageOnlyParagraph(previous) || !isImageOnlyParagraph(current)) continue;
    previous.children = [...(previous.children ?? []), ...(current.children ?? [])];
    children.splice(index, 1);
  }
}

// One picture on a line of its own, such as under its caption, keeps its size.
function markPicturesAmongWords(children: readonly MarkdownNode[]): void {
  if (!children.some(isWords)) return;
  const images = children.filter((child) => child.type === 'image');
  for (const image of images) {
    const at = children.indexOf(image);
    const before = children.at(at - 1);
    const after = children.at(at + 1);
    const ownLine =
      (at === 0 || before?.type === 'break' || /\n[ \t]*$/.test(before?.value ?? '')) &&
      (!after || after.type === 'break' || /^[ \t]*\n/.test(after.value ?? ''));
    if (ownLine && images.length === 1) continue;
    image.data = { ...image.data, hProperties: { ...image.data?.hProperties, [AMONG_WORDS]: '' } };
  }
}

/**
 * Keeps several pictures from filling the chat. Pictures a reply puts in
 * paragraphs of their own, one after another, join into one paragraph, so they
 * show as one strip instead of a column, and pictures written among words are
 * marked to show small.
 */
export function remarkImageRuns() {
  return joinRuns;
}
