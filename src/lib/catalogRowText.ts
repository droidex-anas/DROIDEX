// A harness publishes its commands, skills and plugins as their authors wrote
// them: `plugin:skill-name.md`, a paragraph of markdown. A one-line row reads
// them as a short name in sentence case beside the first sentence or clause.

import { markdownToPlainText } from './markdownText';

// Past this, a first sentence is cut back to a clause, or else to a word.
const SUMMARY_MAX = 64;
// A clause cut shorter than this says too little, so the cut moves to a word.
const SUMMARY_MIN = 24;

const FILE_EXTENSION = /\.(?:md|mdx|markdown|txt|toml|json|ya?ml)$/i;
// Abbreviations whose period does not end the sentence.
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|incl|approx)$/i;
// Where a clause ends, the stronger breaks first: a list's commas only when
// nothing else fits.
const CLAUSE_BREAKS = [/[;:]\s|\s[-–—]\s|\s\(/g, /,\s/g];
const TRAILING_PUNCTUATION = /[\s.,;:]+$/;

// `superpowers:frontend-design.md` reads as `Frontend design`.
function sentenceName(name: string): string {
  const bare = (name.split(/[:/]/).at(-1) ?? '').replace(FILE_EXTENSION, '');
  const words = bare.replace(/[-_\s]+/g, ' ').trim() || name;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// A heading is the description's title, not what it says.
function plainText(markdown: string): string {
  return markdownToPlainText(markdown.replace(/^\s{0,3}#{1,6}\s.*$/gm, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function firstSentence(text: string): string {
  for (const match of text.matchAll(/[.!?](?=\s|$)/g)) {
    if (!ABBREVIATION.test(text.slice(0, match.index))) return text.slice(0, match.index + 1);
  }
  return text;
}

function shorten(sentence: string): string {
  if (sentence.length <= SUMMARY_MAX) return sentence;
  const head = sentence.slice(0, SUMMARY_MAX);
  for (const breaks of CLAUSE_BREAKS) {
    const clause = [...head.matchAll(breaks)]
      .map((match) => match.index)
      .filter((at) => at >= SUMMARY_MIN)
      .at(-1);
    if (clause !== undefined) return sentence.slice(0, clause);
  }
  const word = head.lastIndexOf(' ');
  return `${head.slice(0, word > 0 ? word : SUMMARY_MAX).replace(TRAILING_PUNCTUATION, '')}…`;
}

/**
 * A catalog row's name and description as one line reads them: the name
 * without its namespace or file extension, in sentence case (a display name
 * the harness gives is kept as written, since it is often a product's), and
 * the description's first sentence or clause in plain text, without its
 * closing period.
 */
export function catalogRowText(row: { name: string; displayName?: string; description?: string }): {
  name: string;
  description: string;
} {
  return {
    name: row.displayName ?? sentenceName(row.name),
    description: shorten(firstSentence(plainText(row.description ?? ''))).replace(
      TRAILING_PUNCTUATION,
      '',
    ),
  };
}
