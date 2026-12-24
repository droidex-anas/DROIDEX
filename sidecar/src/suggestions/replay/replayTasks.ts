import { IndexedMessages, type IndexedMessage } from '../tasks/indexedMessages.js';
import { appWrote } from '../tasks/readChatTasks.js';
import {
  clausesOf,
  goesOnElsewhere,
  saysFinished,
  type OpenTask,
} from '../tasks/reconcileTasks.js';
import { LOOK_BACK, topTasks } from '../tasks/SuggestedTasks.js';
import { openings, TaskLedger, type TaskLedgerRequest } from '../tasks/TaskLedger.js';
import { coverage, termsOf } from '../tasks/taskWords.js';
import {
  firstLineSince,
  type PastChat,
  type PastHistory,
  type PastTranscript,
} from './pastChats.js';

export const WEEK = 7 * 24 * 60 * 60 * 1_000;

type Commits = TaskLedgerRequest['commits'];
type Said = IndexedMessage & { chat: string };

/** One new chat the user opened, and what its screen would have suggested. */
export interface OpenedChat {
  workspace: string;
  openedAt: number;
  /** Best first, as shown. */
  tasks: OpenTask[];
  /** Those the user opened that chat with. */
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
  commitsBefore: (workspace: string, moment: number) => Promise<Commits>,
): Promise<OpenedChat[]> {
  const past = new PastMessages(db);
  const ledger = new TaskLedger(db, past);
  const opened: OpenedChat[] = [];
  for (const workspace of new Set(chats.map((chat) => chat.workspace))) {
    const neighbours = chats.filter((chat) => chat.workspace === workspace);
    const said = neighbours.flatMap(messagesOf);
    const firsts = neighbours.flatMap(({ isOwn, appSessionId: chat, transcripts }) =>
      isOwn
        ? transcripts.flatMap(({ messages }) => messages.slice(0, 1).map((m) => ({ ...m, chat })))
        : [],
    );
    for (const opening of openings(firsts)) {
      const openedAt = opening.ts;
      if (openedAt < since) continue;
      const startedAt = performance.now();
      const commits = await commitsBefore(workspace, openedAt);
      past.moment = openedAt;
      const tasks = await tasksAsOf(openedAt, ledger, neighbours, commits);
      const readMs = performance.now() - startedAt;
      const next = said.filter(
        (message) =>
          message.author === 'user' &&
          !appWrote(message) &&
          message.ts >= openedAt &&
          message.ts < openedAt + WEEK,
      );
      opened.push({
        workspace,
        openedAt,
        tasks,
        askedNext: tasks.filter((task) => tookUp(task, opening)),
        askedWithinWeek: tasks.filter((task) => next.some((message) => tookUp(task, message))),
        maybeFinished: tasks.filter((task) => mayBeFinished(task, openedAt, said, commits)),
        readMs,
      });
    }
  }
  return opened.sort((left, right) => left.openedAt - right.openedAt);
}

/** The index as it stood at a moment. */
class PastMessages extends IndexedMessages {
  moment = 0;

  override *of(providerSessionId: string, after: number): Generator<IndexedMessage> {
    for (const message of super.of(providerSessionId, after))
      if (message.ts < this.moment) yield message;
  }
}

const messagesOf = (chat: PastChat): Said[] =>
  chat.transcripts.flatMap(({ messages }) =>
    messages.map((message) => ({ ...message, chat: chat.appSessionId })),
  );

async function tasksAsOf(
  now: number,
  ledger: TaskLedger,
  chats: readonly PastChat[],
  commits: Commits,
): Promise<OpenTask[]> {
  const known = chats.flatMap((chat) => chatAsOf(chat, now) ?? []);
  const { tasks } = await ledger.read(
    { now, chats: known.map(({ request }) => request), commits, written: [] },
    known.flatMap(({ transcripts }) => transcripts),
    () => false,
  );
  return topTasks(tasks, ({ sources }) => sources[0].chat);
}

/** A chat as it stood then, or undefined when it had not begun or was too old. */
function chatAsOf(chat: PastChat, now: number) {
  const { appSessionId, title, isOwn } = chat;
  const stored = chat.transcripts.flatMap((transcript) => transcriptAsOf(transcript, now) ?? []);
  if (!stored.some(({ entry }) => now - entry.summary.updatedAt < LOOK_BACK)) return undefined;
  const mayNameTasks = isOwn && !stored.some(({ isRunning }) => isRunning);
  return {
    request: { appSessionId, title, isOwn, mayNameTasks },
    transcripts: stored.map(({ entry }) => ({ appSessionId, entry })),
  };
}

// A transcript only ever grows, so an earlier one is the same file cut short.
function transcriptAsOf(transcript: PastTranscript, now: number) {
  const { entry, messages, beganAt } = transcript;
  const last = messages.findLast(({ ts }) => ts < now);
  if (!last || beganAt >= now) return undefined;
  const cut = firstLineSince(transcript, now);
  return {
    entry: {
      ...entry,
      sizeBytes: cut ?? entry.sizeBytes,
      summary: { ...entry.summary, updatedAt: last.ts },
    },
    // An idle chat goes on with the user's next prompt, a running one with anything else.
    isRunning:
      cut !== undefined &&
      !messages.some(({ offset, author }) => offset === cut && author === 'user'),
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

// A chat that broke off is taken up again by any prompt in it, or by going on with it in another.
function tookUp(task: OpenTask, { chat, text }: Said): boolean {
  if (asksFor(task, text)) return true;
  if (task.kind !== 'broken') return false;
  const source = task.sources[0].chat;
  return (
    chat === source ||
    goesOnElsewhere({ chat: source, quote: task.quote }, { by: 'user', chat, text })
  );
}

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
