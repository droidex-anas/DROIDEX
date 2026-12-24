import type { SuggestedTask, SuggestedTaskKind } from '@droidex/protocol';

const WHY: Record<SuggestedTaskKind, string> = {
  deferred: 'Deferred in',
  plan: 'Plan unfinished in',
  promise: 'Still to do in',
  blocker: 'Blocked in',
  broken: 'Stopped on an error in',
};

function day(ts: number): string {
  const date = new Date(ts);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'today';
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'yesterday';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Why the task is there and since when, such as "Deferred in Pairing fixes, Dec 18". */
export function whyOpen({ kind, saidBy, sources: [source] }: SuggestedTask): string {
  // A pull request's own checks say so, and nobody in the chat that follows it did.
  const why = saidBy ? WHY[kind] : 'Checks failed on a pull request from';
  return `${why} ${source.title}, ${day(source.ts)}`;
}

const list = (items: readonly string[]): string =>
  new Intl.ListFormat('en', { type: 'conjunction' }).format(items);

/** A prompt to edit before it is sent: the goal, the words it rests on, and where things stand. */
export function taskPrompt(task: SuggestedTask): string {
  const { title, quote, saidBy, done, left, sources } = task;
  const said = {
    user: `I said in “${sources[0].title}”: “${quote}”`,
    agent: `“${sources[0].title}” left it open: “${quote}”`,
  };
  const chats = sources.map((source) => `“${source.title}” (${day(source.ts)})`);
  return [
    `${title.replace(/[.\s]+$/, '')}.`,
    '',
    ...(quote ? [saidBy ? said[saidBy] : quote] : []),
    ...(done.length > 0 ? [`Already done: ${list(done)}.`, `Left: ${list(left)}.`] : []),
    `Earlier chats: ${list(chats)}.`,
    '',
    'Check where this stands now before changing anything.',
  ].join('\n');
}
