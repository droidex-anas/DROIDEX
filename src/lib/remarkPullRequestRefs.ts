interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: { hName: string; hProperties: { number: string } };
}

// `#826` the way GitHub links it: not glued to a word, a path, an entity or
// another `#`.
const PR_REF = /(?<![\w#/&])#[1-9]\d*\b/g;
const WHOLE_PR_REF = /^#[1-9]\d*$/;

// `original` is the text or inline code reading `#826`. It stays the child, so
// a chat without a GitHub repository renders exactly what the author wrote.
function pullRequestRef(original: MarkdownNode): MarkdownNode {
  return {
    type: 'pullRequestRef',
    data: { hName: 'pr-ref', hProperties: { number: (original.value ?? '').slice(1) } },
    children: [original],
  };
}

function splitText(node: MarkdownNode): MarkdownNode[] {
  const text = node.value ?? '';
  const parts: MarkdownNode[] = [];
  let last = 0;
  for (const match of text.matchAll(PR_REF)) {
    if (match.index > last) parts.push({ type: 'text', value: text.slice(last, match.index) });
    parts.push(pullRequestRef({ type: 'text', value: match[0] }));
    last = match.index + match[0].length;
  }
  if (parts.length === 0) return [node];
  if (last < text.length) parts.push({ type: 'text', value: text.slice(last) });
  return parts;
}

function markRefs(parent: MarkdownNode): void {
  if (!parent.children) return;
  parent.children = parent.children.flatMap((child) => {
    // A link's label is the author's own text for another target.
    if (child.type === 'link' || child.type === 'linkReference') return [child];
    if (child.type === 'text') return splitText(child);
    if (child.type === 'inlineCode' && WHOLE_PR_REF.test(child.value ?? '')) {
      return [pullRequestRef(child)];
    }
    markRefs(child);
    return [child];
  });
}

/**
 * Marks pull request numbers (`#826` in prose, or alone in inline code) as
 * `pr-ref` elements. Whether one links is decided when it renders, from the
 * chat's GitHub repository, since settled replies are cached as element trees.
 */
export function remarkPullRequestRefs() {
  return markRefs;
}
