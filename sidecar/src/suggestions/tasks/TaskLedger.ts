import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { SearchableSessionFileEntry } from '../../sessionFileCache.js';
import type { IndexedMessage, IndexedMessages } from './indexedMessages.js';
import { appWrote, readChatTasks } from './readChatTasks.js';
import {
  couldSettle,
  openTasks,
  settledTasks,
  signalFor,
  type KnownTask,
  type OpenTask,
  type TaskEvidence,
  type TaskSignal,
} from './reconcileTasks.js';

interface LedgerChat {
  appSessionId: string;
  title: string;
  isOwn: boolean;
  mayNameTasks: boolean;
  /** Its first prompt is an agent's brief, which says nothing for the user. */
  openedWithBrief?: boolean;
}

export interface TaskLedgerRequest {
  /** Every chat of one workspace. Only the user's own that they would go back to can be one. */
  chats: LedgerChat[];
  commits: { ts: number; text: string }[];
  /** Briefs and ideas that stand here, to learn which were finished since. */
  written: KnownTask[];
  now: number;
}

export interface TaskLedgerReply {
  tasks: OpenTask[];
  /** The keys of written tasks that are finished or dropped. */
  settled: string[];
  /** Chats are still being read: ask again. It lets a search in between two reads. */
  pending: boolean;
}

/** One stored transcript of a chat. A compacted chat has several. */
export interface ChatTranscript {
  appSessionId: string;
  entry: SearchableSessionFileEntry;
}

/**
 * Of the messages that open each transcript, those with which the user opened a
 * new chat. A chat goes on after compaction, and one that opens with the same
 * words is an automation's next run or a fork.
 */
export function openings<First extends IndexedMessage & { chat: string }>(
  firsts: readonly First[],
): First[] {
  const seen = new Set<string>();
  return [...firsts]
    .sort((left, right) => left.ts - right.ts)
    .filter((first) => {
      const isNew = !seen.has(first.chat) && !seen.has(first.text);
      seen.add(first.chat).add(first.text);
      return isNew && first.author === 'user' && !appWrote(first);
    });
}

/**
 * When each brief was sent. A compacted chat has it only in its first transcript,
 * and a fork repeats it, so it is known by its time rather than its place.
 */
export function briefTimesOf(
  chats: readonly { appSessionId: string; openedWithBrief?: boolean }[],
  transcripts: readonly ChatTranscript[],
  messages: IndexedMessages,
): Set<number> {
  const briefed = new Set(chats.flatMap((chat) => (chat.openedWithBrief ? chat.appSessionId : [])));
  const times = new Map<string, number>();
  for (const { appSessionId: chat, entry } of transcripts) {
    const first = briefed.has(chat) && messages.first(entry.providerSessionId);
    if (first) times.set(chat, Math.min(first.ts, times.get(chat) ?? first.ts));
  }
  return new Set(times.values());
}

// Bump it when the rules change, so every chat is read again.
const RULES_VERSION = 5;

/**
 * The work each workspace leaves open, built in the search worker from the
 * messages already indexed there. What a chat says is kept beside the index
 * and read again only when the chat changed, so all of it can be rebuilt.
 */
export class TaskLedger {
  private readonly savedSignals: StatementSync;
  private readonly saveSignals: StatementSync;
  private readonly dropRemovedChats: StatementSync;
  private readonly indexedBytes: StatementSync;
  // What an unfinished reading has so far. Its next call has the same `now`.
  private gathered?: {
    now: number;
    signals: TaskSignal[];
    evidence: TaskEvidence[];
    chatsRead: Set<string>;
  };

  constructor(
    private readonly db: DatabaseSync,
    private readonly messages: IndexedMessages,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_task_signals (
        provider_session_id TEXT PRIMARY KEY,
        stamp TEXT NOT NULL,
        signals TEXT NOT NULL
      )
    `);
    this.savedSignals = db.prepare(
      'SELECT stamp, signals FROM chat_task_signals WHERE provider_session_id = ?',
    );
    this.saveSignals = db.prepare(`
      INSERT INTO chat_task_signals (provider_session_id, stamp, signals) VALUES (?, ?, ?)
      ON CONFLICT(provider_session_id) DO UPDATE SET stamp = excluded.stamp, signals = excluded.signals
    `);
    this.dropRemovedChats = db.prepare(`
      DELETE FROM chat_task_signals
      WHERE provider_session_id NOT IN (SELECT provider_session_id FROM history_search_state)
    `);
    this.indexedBytes = db.prepare(
      'SELECT indexed_bytes FROM history_search_state WHERE provider_session_id = ?',
    );
  }

  async read(
    request: TaskLedgerRequest,
    transcripts: readonly ChatTranscript[],
    outOfTime: () => boolean,
  ): Promise<TaskLedgerReply> {
    const { now, commits, written } = request;
    const briefTimes = briefTimesOf(request.chats, transcripts, this.messages);
    if (this.gathered?.now !== now) {
      const signals = await this.signalsOf(request, transcripts, briefTimes, outOfTime);
      if (!signals) return { tasks: [], settled: [], pending: true };
      // Not before: it also drops chats the index has yet to reach, which the next call goes on from.
      this.dropRemovedChats.run();
      const evidence = commits.map((commit) => ({ ...commit, by: 'commit' as const }));
      this.gathered = { now, signals, evidence, chatsRead: new Set() };
    }
    const { signals, evidence } = this.gathered;
    const briefs = written.map(signalFor);
    if (!this.gatherEvidence(this.gathered, briefs, transcripts, briefTimes, outOfTime))
      return { tasks: [], settled: [], pending: true };
    this.gathered = undefined;
    const own = new Set(request.chats.flatMap((chat) => (chat.isOwn ? chat.appSessionId : [])));
    const firsts = transcripts.flatMap(({ appSessionId: chat, entry }) => {
      const first = own.has(chat) && this.messages.first(entry.providerSessionId);
      return first ? { ...first, chat } : [];
    });
    const chatsOpened = openings(firsts).map(({ ts }) => ts);
    return {
      tasks: openTasks(signals, evidence, now, chatsOpened),
      settled: settledTasks(written, evidence),
      pending: false,
    };
  }

  /** What the chats leave open, or undefined when time ran out first. */
  private async signalsOf(
    { chats }: TaskLedgerRequest,
    transcripts: readonly ChatTranscript[],
    briefTimes: ReadonlySet<number>,
    outOfTime: () => boolean,
  ): Promise<TaskSignal[] | undefined> {
    const sources = new Map(
      chats.filter((chat) => chat.mayNameTasks).map((chat) => [chat.appSessionId, chat]),
    );
    const signals: TaskSignal[] = [];
    const newest = new Map<string, SearchableSessionFileEntry>();
    for (const { appSessionId, entry } of transcripts) {
      const other = newest.get(appSessionId);
      if (!other || entry.summary.updatedAt > other.summary.updatedAt)
        newest.set(appSessionId, entry);
    }
    // A compacted chat went on in another transcript, so only its newest shows how it ended.
    for (const [appSessionId, entry] of newest) {
      const chat = sources.get(appSessionId);
      if (!chat) continue;
      const indexed = this.indexedBytes.get(entry.providerSessionId)?.indexed_bytes;
      const { openedWithBrief = false } = chat;
      const stamp = [RULES_VERSION, entry.sizeBytes, entry.mtimeMs, indexed, openedWithBrief].join(
        ':',
      );
      const known = this.savedSignals.get(entry.providerSessionId);
      if (known?.stamp === stamp) {
        signals.push(...(JSON.parse(String(known.signals)) as TaskSignal[]));
        continue;
      }
      if (outOfTime()) return undefined;
      const found = await this.readChat(chat, entry, briefTimes);
      this.saveSignals.run(entry.providerSessionId, stamp, JSON.stringify(found));
      signals.push(...found);
    }
    return signals;
  }

  /** Adds what was said since that could settle them. False when time ran out first. */
  private gatherEvidence(
    { signals, evidence, chatsRead }: NonNullable<TaskLedger['gathered']>,
    written: readonly TaskSignal[],
    transcripts: readonly ChatTranscript[],
    briefTimes: ReadonlySet<number>,
    outOfTime: () => boolean,
  ): boolean {
    const open = [...signals, ...written];
    const since = Math.min(...open.map(({ ts }) => ts));
    const matters = couldSettle(open);
    for (const { appSessionId: chat, entry } of transcripts) {
      if (entry.summary.updatedAt <= since || chatsRead.has(entry.providerSessionId)) continue;
      if (outOfTime()) return false;
      for (const message of this.messages.of(entry.providerSessionId, since)) {
        if (briefTimes.has(message.ts)) continue;
        const by = appWrote(message) ? 'agent' : message.author;
        const item: TaskEvidence = { ts: message.ts, text: message.text, by, chat };
        if (matters(item)) evidence.push(item);
      }
      chatsRead.add(entry.providerSessionId);
    }
    return true;
  }

  clear(): void {
    this.db.exec('DELETE FROM chat_task_signals');
  }

  private async readChat(
    { appSessionId, title }: LedgerChat,
    { providerSessionId, path, sizeBytes }: SearchableSessionFileEntry,
    briefTimes: ReadonlySet<number>,
  ): Promise<TaskSignal[]> {
    const first = this.messages.first(providerSessionId);
    // A chat DROIDEX opened with its own prompt does someone else's task.
    if (first && appWrote(first)) return [];
    const lastPrompt = () =>
      [...this.messages.of(providerSessionId, 0)].findLast(({ author }) => author === 'user');
    const chat = {
      appSessionId,
      providerSessionId,
      path,
      sizeBytes,
      title,
      briefTimes,
      lastPrompt,
    };
    try {
      return await readChatTasks(chat);
    } catch (error) {
      // The chat's file went away after the index last looked.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
}
