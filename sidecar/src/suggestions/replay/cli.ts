// Replays the user's own past chats to see how good Suggested tasks would have
// been. Runs on this computer, changes and sends nothing, and prints counts only.
//
//   npm run suggestions:replay
//   npm run suggestions:replay -- --days 30
//
// With --bot it sends the made-up conversations of botReplies.ts to a model
// instead, and shows what it guessed the user would tell Bot next. That uses
// your account, and nothing of your chats.
//
//   npm run suggestions:replay -- --bot claude
//   npm run suggestions:replay -- --bot droid --model <id> --times 3

import { parseArgs } from 'node:util';
import { ANSWERING_PROVIDERS, type AnsweringProvider } from '@droidex/protocol';
import { droidexHistoryDir } from '../../droidexPaths.js';
import type { Provider } from '../../providers/session.js';
import { recentCommits } from '../tasks/recentCommits.js';
import { LOOK_BACK } from '../tasks/SuggestedTasks.js';
import { guessBotReplies, type BotReplyGuess } from './botReplies.js';
import { openPastHistory } from './pastChats.js';
import { replayTasks, WEEK, type OpenedChat } from './replayTasks.js';

const DAY = 24 * 60 * 60 * 1_000;

const { values } = parseArgs({
  options: {
    days: { type: 'string', default: '45' },
    bot: { type: 'string' },
    model: { type: 'string' },
    times: { type: 'string', default: '1' },
  },
});
const now = Date.now();
if (values.bot === undefined) await replayPastChats();
else await replayBotReplies(values.bot);

async function replayPastChats(): Promise<void> {
  const days = Number(values.days);
  if (!(days > 0)) throw new Error('--days takes a number of days, such as 30.');
  const history = openPastHistory(droidexHistoryDir());
  const opened = await replayTasks(history, now - days * DAY, (workspace, moment) =>
    // Git keeps whole seconds, so one from the same second may have come later.
    recentCommits(workspace, moment - LOOK_BACK, moment - 1_000),
  );
  history.db.close();
  printCounts(opened);
}

async function replayBotReplies(harness: string): Promise<void> {
  const provider = ANSWERING_PROVIDERS.find((kind) => kind === harness);
  if (!provider) throw new Error(`--bot takes one of ${ANSWERING_PROVIDERS.join(', ')}.`);
  const times = Number(values.times);
  if (!Number.isInteger(times) || times < 1) throw new Error('--times takes a whole number.');
  const answering = await openProvider(provider);
  const guesses: BotReplyGuess[] = [];
  for (let time = 0; time < times; time += 1)
    guesses.push(
      ...(await guessBotReplies(
        provider,
        (question, signal) => answering.ask(question, signal),
        values.model,
      )),
    );
  printGuesses(guesses);
  // Some harnesses keep a process open for the next question.
  process.exit();
}

async function openProvider(kind: AnsweringProvider): Promise<Required<Pick<Provider, 'ask'>>> {
  switch (kind) {
    case 'claude':
      return new (await import('../../providers/claude/ClaudeProvider.js')).ClaudeProvider();
    case 'codex':
      return new (await import('../../providers/codex/CodexProvider.js')).CodexProvider();
    case 'opencode':
      return new (await import('../../providers/opencode/OpenCodeProvider.js')).OpenCodeProvider();
    case 'droid': {
      const { DroidProvider } = await import('../../providers/droid/DroidProvider.js');
      const { DroidRuntime } = await import('../../DroidRuntime.js');
      return new DroidProvider(new DroidRuntime(), () => undefined);
    }
  }
}

function printGuesses(guesses: readonly BotReplyGuess[]): void {
  for (const { name, guesses: found, isRight } of guesses)
    console.log(`${isRight ? 'right' : 'WRONG'}  ${name}: ${found.join(' | ') || 'no guess'}`);
  const right = (among: readonly BotReplyGuess[]) =>
    of(among.filter(({ isRight }) => isRight).length, among.length);
  const tokens = guesses.reduce((total, guess) => total + guess.tokens, 0);
  console.log('');
  printRows([
    ['Guessed the next step', right(guesses.filter(({ isQuietCase }) => !isQuietCase))],
    ['Stayed quiet', right(guesses.filter(({ isQuietCase }) => isQuietCase))],
    ['Tokens for one', String(Math.round(tokens / guesses.length))],
    ['Time for one, median', `${String(median(guesses.map(({ ms }) => ms)))} ms`],
  ]);
}

function printCounts(chats: readonly OpenedChat[]): void {
  const weekPassed = chats.filter(({ openedAt }) => now - openedAt >= WEEK);
  const helped = chats.filter(({ tasks }) => tasks.length > 0);
  const count = (pick: (chat: OpenedChat) => readonly unknown[], among = chats) =>
    among.reduce((total, chat) => total + pick(chat).length, 0);
  const times = chats.map(({ readMs }) => Math.round(readMs));
  const suggested = count(({ tasks }) => tasks);
  const different = new Set(
    chats.flatMap(({ workspace, tasks }) => tasks.map(({ key }) => `${workspace} ${key}`)),
  ).size;
  printRows([
    ['New chats replayed', String(chats.length)],
    ['Repositories', String(new Set(chats.map(({ workspace }) => workspace)).size)],
    ['Had something to suggest', of(helped.length, chats.length)],
    [
      'Asked for next',
      of(helped.filter((chat) => chat.askedNext.length > 0).length, helped.length),
    ],
    ['Tasks suggested', `${String(suggested)}, of which ${String(different)} different`],
    [
      'Asked for within a week',
      of(
        count(({ askedWithinWeek }) => askedWithinWeek, weekPassed),
        count(({ tasks }) => tasks, weekPassed),
      ),
    ],
    [
      'May have been finished',
      of(
        count(({ maybeFinished }) => maybeFinished),
        suggested,
      ),
    ],
    ['Time to read, median', `${String(median(times))} ms`],
    ['Time to read, slowest', `${String(Math.max(0, ...times))} ms`],
    ['Tokens', '0'],
  ]);
}

function of(part: number, whole: number): string {
  const share = whole ? ` (${String(Math.round((part / whole) * 100))}%)` : '';
  return `${String(part)} of ${String(whole)}${share}`;
}

function median(values: readonly number[]): number {
  return values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)] ?? 0;
}

function printRows(rows: readonly (readonly [string, string])[]): void {
  for (const [label, value] of rows) console.log(`${label.padEnd(26)}${value}`);
}
