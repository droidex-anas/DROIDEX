import { closesFence, openingFence, type OpenFence } from './markdownBlockScan';

export interface MarkdownAppFence {
  complete: boolean;
  // 1-based line of the opening fence, matching the positions remark reports,
  // so a renderer can tell one fence from another without counting renders.
  startLine: number;
}

// Where each app fence stands, by line index, its closing line included.
function appFenceSpans(
  lines: readonly string[],
): { start: number; end: number; closed: boolean }[] {
  const spans: { start: number; end: number; closed: boolean }[] = [];
  let open: { fence: OpenFence; start: number } | null = null;

  for (const [index, line] of lines.entries()) {
    if (open) {
      if (closesFence(line, open.fence)) {
        if (open.fence.info === 'app') spans.push({ start: open.start, end: index, closed: true });
        open = null;
      }
      continue;
    }
    const fence = openingFence(line);
    if (fence) open = { fence, start: index };
  }

  if (open?.fence.info === 'app') {
    spans.push({ start: open.start, end: lines.length - 1, closed: false });
  }
  return spans;
}

export function appFencesInMarkdown(markdown: string): MarkdownAppFence[] {
  return appFenceSpans(markdown.split(/\r?\n/)).map(({ start, closed }) => ({
    complete: closed,
    startLine: start + 1,
  }));
}

/** A quote as it is shown: a visual in it is named, where only its source would be. */
export function withVisualsNamed(quote: string): string {
  const lines = quote.split(/\r?\n/);
  for (const { start, end } of appFenceSpans(lines).reverse()) {
    const lead = lines[start].replace(/(?:`{3}|~{3}).*/, '');
    // A line of its own, so it joins no paragraph or table beside it.
    const blank = lead.replace(/[^>\s]/g, ' ');
    lines.splice(
      start,
      end - start + 1,
      ...(start > 0 && blank === lead ? [blank] : []),
      `${lead}Visual`,
      blank,
    );
  }
  return lines.join('\n');
}

export function hasAppBlock(markdown: string): boolean {
  return appFencesInMarkdown(markdown).length > 0;
}

export function hasCompleteAppBlock(markdown: string): boolean {
  return appFencesInMarkdown(markdown).some((fence) => fence.complete);
}

export function hasIncompleteAppBlock(markdown: string): boolean {
  return appFencesInMarkdown(markdown).some((fence) => !fence.complete);
}
