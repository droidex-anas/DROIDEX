// How two memories are compared: by the words that carry their meaning.

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'have',
  'when',
  'always',
  'never',
  'use',
  'avoid',
  'prefer',
  'keep',
  'make',
  'only',
  'into',
  'over',
  'your',
  'should',
  'must',
  'dont',
  'not',
  'all',
  'any',
  'but',
  'are',
  'was',
]);

function significantTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return new Set(words);
}

function hasOpposingDirective(a: string, b: string): boolean {
  const negRe = /\b(never|don't|do not|avoid|no |stop |disable|without)\b/i;
  const posRe = /\b(always|prefer|use |enable|must |default to|require)\b/i;
  return (negRe.test(a) && posRe.test(b)) || (posRe.test(a) && negRe.test(b));
}

const sharedTokens = (a: Set<string>, b: Set<string>): number =>
  [...a].filter((word) => b.has(word)).length;

/** Whether one rule says to do what the other says not to. */
export const opposes = (a: string, b: string): boolean =>
  hasOpposingDirective(a, b) && sharedTokens(significantTokens(a), significantTokens(b)) >= 2;

// Words any two sentences about code may share.
const SAYS_LITTLE =
  /\b(?:instead|rather|than|longer|more|now|new|again|repo|repository|project|code|chats?)\b/gi;

/** Whether these words are about what a memory is about, going by one word they share. */
export const mentions = (words: string, memory: string): boolean =>
  sharedTokens(
    significantTokens(memory.replace(SAYS_LITTLE, ' ')),
    significantTokens(words.replace(SAYS_LITTLE, ' ')),
  ) > 0;

// "Installs" and "installing" are one word here, and so are "repo" and "repository".
const alike = (a: string, b: string): boolean =>
  a.slice(0, Math.max(4, Math.min(a.length, b.length) - 2)) ===
  b.slice(0, Math.max(4, Math.min(a.length, b.length) - 2));

const BACKED = 0.6;

/** Whether most of what a new memory says is in these words, so they can vouch for it. */
export function backedBy(memory: string, words: string): boolean {
  const said = [...significantTokens(words)];
  const claims = [...significantTokens(memory)];
  const backed = claims.filter((claim) => said.some((word) => alike(claim, word)));
  return backed.length > 0 && backed.length >= claims.length * BACKED;
}

const NOT = /\b(?:never|don't|do not|not|avoid|stop|without|instead of|rather than|no longer)\b/;

// "Use npm, never pnpm" and "use pnpm, never npm" share every word, so a word
// counts as another one where the text says not to.
function meantTokens(text: string): Set<string> {
  const clauses = text
    .toLowerCase()
    .replace(/’/g, "'")
    .split(new RegExp(`[.,;:]\\s|(?=${NOT.source})`));
  return new Set(
    clauses.flatMap((clause) => {
      const words = [...significantTokens(clause.replace(NOT, ' '))];
      return NOT.test(clause) ? words.map((word) => `not ${word}`) : words;
    }),
  );
}

// "Never commit without running the tests" asks for both.
const NEVER_WITHOUT = /\b(?:never|don['’]t|do not)\b(.*?)\bwithout\b/gi;

/** Whether a new memory says the reverse of these words: "always" for "never". */
export function reverses(memory: string, words: string): boolean {
  const said = meantTokens(words.replace(NEVER_WITHOUT, '$1'));
  const claims = [...meantTokens(memory.replace(NEVER_WITHOUT, '$1'))];
  const agreed = claims.filter((claim) => said.has(claim));
  const reversed = claims.filter(
    (claim) =>
      !said.has(claim) && said.has(claim.startsWith('not ') ? claim.slice(4) : `not ${claim}`),
  );
  return reversed.length > agreed.length;
}

// High enough that "npm" for "pnpm" in one short sentence is another memory.
const SAME = 0.75;

/** Whether two memories say the same thing in other words. */
export function sameMemory(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const left = meantTokens(a);
  const right = meantTokens(b);
  const shared = sharedTokens(left, right);
  return shared > 0 && shared / (left.size + right.size - shared) >= SAME;
}
