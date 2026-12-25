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

/** Whether a text, which may be about more, names this task. */
export const namesTask = (text: ReadonlySet<string>, task: readonly string[]): boolean =>
  coverage(task, text) >= SAME_TASK;

/** Whether two phrasings name the same task. */
export function sameTask(left: readonly string[], right: readonly string[]): boolean {
  const [short, long] = left.length < right.length ? [left, right] : [right, left];
  return namesTask(new Set(long), short) && short.length * 2 >= long.length;
}
