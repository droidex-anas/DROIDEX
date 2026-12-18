interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
}

function isImageOnlyParagraph(node: MarkdownNode): boolean {
  const children = node.children ?? [];
  return (
    node.type === 'paragraph' &&
    children.some((child) => child.type === 'image') &&
    children.every(
      (child) =>
        child.type === 'image' ||
        child.type === 'break' ||
        (child.type === 'text' && !child.value?.trim()),
    )
  );
}

function joinRuns(parent: MarkdownNode): void {
  const children = parent.children;
  if (!children) return;
  for (const child of children) joinRuns(child);
  for (let index = children.length - 1; index > 0; index--) {
    const previous = children[index - 1];
    const current = children[index];
    if (!isImageOnlyParagraph(previous) || !isImageOnlyParagraph(current)) continue;
    previous.children = [...(previous.children ?? []), ...(current.children ?? [])];
    children.splice(index, 1);
  }
}

/**
 * Joins pictures a reply puts in paragraphs of their own, one after another,
 * into one paragraph, so the chat shows them as one strip instead of a column.
 */
export function remarkImageRuns() {
  return joinRuns;
}
