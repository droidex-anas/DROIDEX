import type { SuggestedTask, SuggestedTaskKind } from '@droidex/protocol';

const WHY: Record<SuggestedTaskKind, string> = {
  deferred: 'Deferred in',
  plan: 'Plan unfinished in',
  promise: 'Still to do in',
  blocker: 'Blocked in',
  broken: 'Stopped on an error in',
};

/** Something is in its way: it is blocked, it broke, or a pull request's checks failed. */
export const isStuck = ({ kind, saidBy }: SuggestedTask): boolean =>
  kind === 'blocker' || kind === 'broken' || !saidBy;

function day(ts: number): string {
  const date = new Date(ts);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'today';
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'yesterday';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Why the task is there, such as "Suggested in Pairing fixes". */
export function whyOpen({ kind, prompt, saidBy, sources: [source] }: SuggestedTask): string {
  // A brief whose chat broke off is there for that, whoever it came from.
  if (!prompt || kind === 'broken') return `${whyKept(kind, saidBy)} ${source.title}`;
  return saidBy === 'user'
    ? `You mentioned it ${day(source.ts)} in ${source.title}`
    : `Suggested in ${source.title}`;
}

function whyKept(kind: SuggestedTaskKind, saidBy: SuggestedTask['saidBy']): string {
  // A pull request's own checks say so, and nobody in the chat that follows it did.
  if (!saidBy) return 'Checks failed on a pull request from';
  // Only the user puts work off. An agent leaves it.
  return kind === 'deferred' && saidBy === 'agent' ? 'Left open in' : WHY[kind];
}

const list = (items: readonly string[]): string =>
  new Intl.ListFormat('en', { type: 'conjunction' }).format(items);

/** A prompt to edit before it is sent: a whole brief, or else the goal, the words it rests on, and where things stand. */
export function taskPrompt(task: SuggestedTask): string {
  if (task.prompt) return task.prompt;
  const { title, quote, saidBy, done, left, sources } = task;
  const [first, ...others] = sources.map((source) => `“${source.title}” (${day(source.ts)})`);
  const lead = saidBy === 'user' ? 'I said in' : 'Left open in';
  return [
    `${title.replace(/[.\s]+$/, '')}.`,
    '',
    quote && saidBy ? `${lead} ${first}: “${quote}”` : `From ${first}. ${quote}`.trim(),
    ...(done.length > 0 ? [`Already done: ${list(done)}.`, `Left: ${list(left)}.`] : []),
    ...(others.length > 0 ? [`See also ${list(others)}.`] : []),
    '',
    'Check where this stands now, then finish what is left.',
  ].join('\n');
}
