// Replays the user's own past chats to see how good Suggested tasks would have
// been. Runs on this computer, changes and sends nothing, and prints counts only.
//
//   npm run suggestions:replay
//   npm run suggestions:replay -- --days 30

import { parseArgs } from 'node:util';
import { droidexHistoryDir } from '../../droidexPaths.js';
import { recentCommits } from '../tasks/recentCommits.js';
import { LOOK_BACK } from '../tasks/SuggestedTasks.js';
import { openPastHistory } from './pastChats.js';
import { replayTasks, type OpenedChat } from './replayTasks.js';

const DAY = 24 * 60 * 60 * 1_000;

const { values } = parseArgs({ options: { days: { type: 'string', default: '45' } } });
const days = Number(values.days);
if (!(days > 0)) throw new Error('--days takes a number of days, such as 30.');

const since = Date.now() - days * DAY;
const history = openPastHistory(droidexHistoryDir());
const commits = new Map<string, ReturnType<typeof recentCommits>>();
const opened = await replayTasks(history, since, (workspace) => {
  const known = commits.get(workspace) ?? recentCommits(workspace, since - LOOK_BACK);
  commits.set(workspace, known);
  return known;
});
history.db.close();
printCounts(opened);

function printCounts(chats: readonly OpenedChat[]): void {
  const helped = chats.filter(({ tasks }) => tasks.length > 0);
  const count = (pick: (chat: OpenedChat) => readonly unknown[]) =>
    chats.reduce((total, chat) => total + pick(chat).length, 0);
  const of = (part: number, whole: number) =>
    `${String(part)} of ${String(whole)}${whole ? ` (${String(Math.round((part / whole) * 100))}%)` : ''}`;
  const times = chats.map(({ readMs }) => Math.round(readMs)).sort((left, right) => left - right);
  const suggested = count(({ tasks }) => tasks);
  const different = new Set(
    chats.flatMap(({ workspace, tasks }) => tasks.map(({ key }) => `${workspace} ${key}`)),
  ).size;
  const rows = [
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
        count(({ askedWithinWeek }) => askedWithinWeek),
        suggested,
      ),
    ],
    [
      'May have been finished',
      of(
        count(({ maybeFinished }) => maybeFinished),
        suggested,
      ),
    ],
    ['Time to read, median', `${String(times[Math.floor(times.length / 2)] ?? 0)} ms`],
    ['Time to read, slowest', `${String(times.at(-1) ?? 0)} ms`],
    ['Tokens', '0'],
  ];
  for (const [label, value] of rows) console.log(`${label.padEnd(26)}${value}`);
}
