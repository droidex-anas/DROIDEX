// The words of a task, and whether some later text is about the same one.

const STOP = new Set(
  (
    'a an the and or but if so as at by for from in into of on onto out over to up with without within ' +
    'is are was were be been being it its this that these those there here then than we i you they he she ' +
    'our my your their me us them do does did done doing have has had will would should could can may might ' +
    'must not no yes also just still now later next soon again after before when while until all any each ' +
    'some more most other another new old same one two three first last thing things stuff way lot bit get ' +
    'got make made let lets please need needs needed want wants like use used using add added finish ' +
    'finished implement implemented fix fixed work works working properly really very actually ok okay sorry oh well'
  ).split(' '),
);

const VERBS = new Set(
  (
    'add allow build bring change clean close complete connect convert create cut debug delete deploy design ' +
    'check do document enable extend finalise finalize finish fix handle hide implement improve investigate make merge migrate move ' +
    'optimise optimize polish port publish push refactor release remove rename replace restore rework rewrite ' +
    'redesign revisit rethink send set ship show simplify sort speed split stop store support switch tackle ' +
    'test tidy track translate try update upgrade wire write'
  ).split(' '),
);

export const startsWithVerb = (text: string): boolean =>
  VERBS.has(/^[a-z]+/i.exec(text)?.[0].toLowerCase() ?? '');

const stem = (word: string): string =>
  word.length > 4 ? word.replace(/(?:ies|ing|ed|es|s|y|e)$/, '') : word.replace(/s$/, '');

export const wordsOf = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The words that tell one task from another, shortened to their stem. */
export function termsOf(text: string): string[] {
  return [
    ...new Set(
      wordsOf(text)
        .filter((word) => word.length > 1 && !STOP.has(word))
        .map(stem),
    ),
  ];
}

/** How much of `terms` the text covers, from 0 to 1. */
export function coverage(terms: readonly string[], text: ReadonlySet<string>): number {
  if (terms.length === 0) return 0;
  return terms.filter((term) => text.has(term)).length / terms.length;
}

const SAME_TASK = 0.75;

/** Whether two phrasings name the same task. */
export function sameTask(left: readonly string[], right: readonly string[]): boolean {
  const [short, long] = left.length < right.length ? [left, right] : [right, left];
  return coverage(short, new Set(long)) >= SAME_TASK && short.length * 2 >= long.length;
}

export interface TaskPart {
  /** Reads on its own: "pairing cancel recovery". */
  text: string;
  terms: string[];
}

/**
 * The separately finishable pieces of a phrase. "Pairing retry and cancel
 * recovery" is two, and both are about pairing.
 */
export function partsOf(subject: string): TaskPart[] {
  const verb = startsWithVerb(subject) ? (/^\S+\s+/.exec(subject)?.[0] ?? '') : '';
  const pieces = subject
    .slice(verb.length)
    .split(/\s*,\s*(?:and\s+)?|\s+(?:and|&|\+)\s+/i)
    .filter((piece) => termsOf(piece).length > 0);
  // Only a plain list splits; a long piece means the "and" belongs to a sentence.
  if (pieces.length < 2 || pieces.length > 4 || pieces.some((piece) => piece.split(' ').length > 5))
    return [part(subject)];
  if (pieces.slice(1).some(startsWithVerb))
    return pieces.map((piece, index) => part(index === 0 ? verb + piece : piece));
  const shared = /^(?!(?:the|a|an)\s)(\S+)\s+\S+$/i.exec(pieces[0])?.[1];
  return pieces.map((piece, index) =>
    part(
      verb +
        (index > 0 && shared && !/^(?:the|a|an)\s/i.test(piece) ? `${shared} ${piece}` : piece),
    ),
  );
}

const part = (text: string): TaskPart => ({ text, terms: termsOf(text) });
