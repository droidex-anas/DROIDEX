import { withVisualsNamed } from './appBlocks';
import { markdownToPlainText } from './markdownText';

const FENCE_LINE = /^[ \t>]*(?:`{3,}|~{3,}).*$/gm;

/** A quote as plain words, for the one or two lines that say what is replied to. */
export function quoteWords(quote: string): string {
  return markdownToPlainText(withVisualsNamed(quote).replace(FENCE_LINE, ''));
}
