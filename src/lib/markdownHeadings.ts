// The headings of a Markdown source, and where each one is once it is rendered.

export interface MarkdownHeading {
  line: number;
  level: 1 | 2 | 3;
  text: string;
  id: string;
  /** Which of the headings with this id it is, since a document can repeat one. */
  nth: number;
}

/** The id a rendered heading carries, from its text. */
export function headingSlug(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function extractMarkdownHeadings(markdown: string): MarkdownHeading[] {
  const headings: MarkdownHeading[] = [];
  const seen = new Map<string, number>();
  let inFence = false;
  for (const [index, line] of markdown.split('\n').entries()) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,3})\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
    if (!match) continue;
    const text = match[2];
    // A link renders as its label alone.
    const id = headingSlug(text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1'));
    const nth = seen.get(id) ?? 0;
    seen.set(id, nth + 1);
    headings.push({ line: index + 1, level: match[1].length as 1 | 2 | 3, text, id, nth });
  }
  return headings;
}

export function headingElement(
  container: Element,
  { id, nth }: MarkdownHeading,
): Element | undefined {
  return Array.from(container.querySelectorAll(`[id="${id}"]`)).at(nth);
}
