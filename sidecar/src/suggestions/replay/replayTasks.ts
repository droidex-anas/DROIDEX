import { IndexedMessages, type IndexedMessage } from '../tasks/indexedMessages.js';
import { appWrote } from '../tasks/readChatTasks.js';
import { clausesOf, saysFinished, type OpenTask } from '../tasks/reconcileTasks.js';
import { LOOK_BACK, topTasks } from '../tasks/SuggestedTasks.js';
import { TaskLedger, type TaskLedgerRequest } from '../tasks/TaskLedger.js';
import { coverage, termsOf } from '../tasks/taskWords.js';
import type { PastChat, PastHistory } from './pastChats.js';

const WEEK = 7 * 24 * 60 * 60 * 1_000;

type Commits = TaskLedgerRequest['commits'];
type Said = IndexedMessage & { chat: string };

/** One new chat the user opened, and what its screen would have suggested. */
export interface OpenedChat {
  workspace: string;
  openedAt: number;
  /** Best first, as shown. */
  tasks: OpenTask[];
  /** Those the user then asked for in that chat. */
  askedNext: OpenTask[];
  /** Those the user asked for or went back to anywhere in the week after. */
  askedWithinWeek: OpenTask[];
  /** Those that looser words say were finished by then. */
  maybeFinished: OpenTask[];
  readMs: number;
}

/**
 * Goes back to each time the user opened a new chat and asks the ledger what it
 * would have suggested then, with everything said or committed later withheld.
 */
export async function replayTasks(
  { db, chats }: PastHistory,
  since: number,
  commitsOf: (workspace: string) => Promise<Commits>,
): Promise<OpenedChat[]> {
  const ledger = new TaskLedger(db, new IndexedMessages(db));
  const opened: OpenedChat[] = [];
  for (const workspace of new Set(chats.map((chat) => chat.workspace))) {
    const neighbours = chats.filter((chat) => chat.workspace === workspace);
    const starts = neighbours.flatMap((chat) => openedByUser(chat) ?? []);
    const chatsOpened = starts.map(({ openedAt }) => openedAt);
    if (!chatsOpened.some((openedAt) => openedAt >= since)) continue;
    const said = neighbours.flatMap(messagesOf);
    const commits = await commitsOf(workspace);
    for (const { chat, openedAt } of starts) {
      if (openedAt < since) continue;
      const startedAt = performance.now();
      const tasks = await tasksAsOf(openedAt, ledger, neighbours, chatsOpened, commits);
      const readMs = performance.now() - startedAt;
      const next = said.filter(
        ({ author, ts }) => author === 'user' && ts >= openedAt && ts < openedAt + WEEK,
      );
      const inThisChat = next.filter((message) => message.chat === chat.appSessionId);
      opened.push({
        workspace,
        openedAt,
        tasks,
        askedNext: tasks.filter((task) => inThisChat.some(({ text }) => asksFor(task, text))),
        askedWithinWeek: tasks.filter((task) => next.some((message) => tookUp(task, message))),
        maybeFinished: tasks.filter((task) => mayBeFinished(task, openedAt, said, commits)),
        readMs,
      });
    }
  }
  return opened.sort((left, right) => left.openedAt - right.openedAt);
}

const messagesOf = (chat: PastChat): Said[] =>
  chat.transcripts.flatMap(({ messages }) =>
    messages.map((message) => ({ ...message, chat: chat.appSessionId })),
  );

function openedByUser(chat: PastChat) {
  const first = messagesOf(chat)
    .sort((left, right) => left.ts - right.ts)
    .at(0);
  if (!chat.isOwn || first?.author !== 'user' || appWrote(first)) return undefined;
  return { chat, openedAt: first.ts };
}

async function tasksAsOf(
  now: number,
  ledger: TaskLedger,
  chats: readonly PastChat[],
  chatsOpened: readonly number[],
  commits: Commits,
): Promise<OpenTask[]> {
  const known = chats.flatMap((chat) => chatAsOf(chat, now) ?? []);
  const { tasks } = await ledger.read(
    {
      now,
      chats: known.map(({ request }) => request),
      chatsOpened: chatsOpened.filter((openedAt) => openedAt < now),
      commits: commits.filter(({ ts }) => ts < now && now - ts < LOOK_BACK),
    },
    known.flatMap(({ transcripts }) => transcripts),
    () => false,
  );
  return topTasks(tasks, ({ sources }) => sources[0].chat);
}

/** A chat as it stood then, or undefined when it had not begun or was too old. */
function chatAsOf(chat: PastChat, now: number) {
  const { appSessionId, title } = chat;
  const stored = chat.transcripts.flatMap((transcript) => transcriptAsOf(transcript, now) ?? []);
  if (!stored.some(({ entry }) => now - entry.summary.updatedAt < LOOK_BACK)) return undefined;
  const mayNameTasks = chat.isOwn && !stored.some(({ isRunning }) => isRunning);
  return {
    request: { appSessionId, title, mayNameTasks },
    transcripts: stored.map(({ entry }) => ({ appSessionId, entry })),
  };
}

// A transcript only ever grows, so an earlier one is the same file cut short.
function transcriptAsOf({ entry, messages }: PastChat['transcripts'][number], now: number) {
  const next = messages.find(({ ts }) => ts >= now);
  const last = messages.findLast(({ ts }) => ts < now);
  if (!last) return undefined;
  return {
    entry: {
      ...entry,
      sizeBytes: next?.offset ?? entry.sizeBytes,
      summary: { ...entry.summary, updatedAt: last.ts },
    },
    isRunning: next?.author === 'agent',
  };
}

const MOST = 0.75;
const MANY = 0.6;

/** The largest share of an open piece's words that a clause has. */
function sharedWith(task: OpenTask, clause: string): number {
  const words = new Set(termsOf(clause));
  return Math.max(...task.left.map((piece) => coverage(termsOf(piece), words)));
}

// The user may ask for the same thing in other words, so this misses some.
const asksFor = (task: OpenTask, text: string): boolean =>
  clausesOf(text).some((clause) => sharedWith(task, clause) >= MOST);

// A chat that broke off is taken up again by any prompt in it.
const tookUp = (task: OpenTask, { chat, text }: Said): boolean =>
  asksFor(task, text) || (task.kind === 'broken' && chat === task.sources[0].chat);

// Looser than the ledger, which already hides what it can tell is finished. So
// this errs towards calling a suggestion wrong, and is worth a look by hand.
function mayBeFinished(
  task: OpenTask,
  now: number,
  said: readonly Said[],
  commits: Commits,
): boolean {
  const since = task.sources[0].ts;
  const before = ({ ts }: { ts: number }) => ts > since && ts < now;
  const soonAfter = ({ ts }: { ts: number }) => ts >= now && ts < now + WEEK;
  const isSaidDone = (text: string, share: number, how = /./) =>
    clausesOf(text).some(
      (clause) => how.test(clause) && saysFinished(clause) && sharedWith(task, clause) >= share,
    );
  return (
    commits.some((commit) => before(commit) && sharedWith(task, commit.text) >= MANY) ||
    said.some(
      (message) =>
        (before(message) && isSaidDone(message.text, MANY)) ||
        (soonAfter(message) && isSaidDone(message.text, MOST, /\balready\b/i)),
    )
  );
}
