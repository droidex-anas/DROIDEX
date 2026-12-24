import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ProviderKind, SessionSummary } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { HistoryPersistence } from '../HistoryPersistence.js';
import {
  LEARNING_INSTRUCTIONS,
  learningPrompt,
  mayTeach,
  supportedChanges,
  type LearnedChange,
  type TypedMessage,
} from '../library/learnedMemories.js';
import { workspaceKeyOf } from '../library/LibraryMemory.js';
import type { MemoryLearning } from '../library/memoryLearning.js';
import type { ProviderAnswer, ProviderQuestion } from '../providers/session.js';
import { LONGEST_TYPED, mayHoldSecret } from './tasks/taskSignals.js';
import { MOST_MESSAGES, promptHash, type TypedPrompts } from './tasks/typedMessages.js';

export interface LearningPassHost {
  /** Undefined without a Library to keep what was learned. */
  learning: () => MemoryLearning | undefined;
  history: () => Partial<Pick<HistoryPersistence, 'typedMessages' | 'reconcileSessionFilePaths'>>;
  whenHistoryKnown: () => Promise<void>;
  chat: (appSessionId: string) => SessionSummary | undefined;
  /** DROIDEX ran the chat for the user themselves, not for a Project. */
  isOwnChat: (chat: SessionSummary) => boolean;
  /** The user has not left this folder's repository out of what DROIDEX reads. */
  mayRead: (cwd: string) => boolean;
  isAgentWorking: () => boolean;
  liveSessionFile: (providerSessionId: string) => string | undefined;
  ask: (
    provider: ProviderKind,
    question: ProviderQuestion,
    signal: AbortSignal,
  ) => Promise<ProviderAnswer>;
}

/** The user often answers right away, and then the chat was not finished. */
const SETTLES_AFTER = 2 * 60 * 1_000;
/** A small model needs seconds, so a harness this slow is stuck. */
const ANSWERS_WITHIN = 90 * 1_000;

// An agent asks once whether to remember a rule it was just told.
const DECLINES =
  /^(?:no|nope|nah)(?:[,.\s]+(?:thanks?|thank you|no need|need|don['’]?t|not now|it['’]?s (?:ok(?:ay)?|fine)|(?:to )?(?:remember|save) (?:it|that|this)))*[.!\s]*$/i;

// Asked anew after every wait: the type checker takes one look at a signal for all later ones.
const isOver = (signal: AbortSignal): boolean => signal.aborted;

/**
 * Memory upkeep's learning pass: once no agent is working, one small model
 * reads what the user typed since the last pass and says what memory should
 * learn. Each repository is one question, and most need none.
 */
export class LearningPass {
  private settling?: NodeJS.Timeout;
  // Chats whose last typed prompt could teach something.
  private readonly justTaught = new Set<string>();

  constructor(private readonly host: LearningPassHost) {}

  /**
   * The user typed this prompt by hand. Only a hash of it is kept, to know it
   * again in the chat, and only when it could teach memory something.
   */
  typed(appSessionId: string, text: string, since: number): void {
    const isAnswer = this.justTaught.delete(appSessionId);
    if (isAnswer && DECLINES.test(text.trim())) this.host.learning()?.declined(appSessionId);
    else if (text.length <= LONGEST_TYPED && mayTeach(text) && !mayHoldSecret(text)) {
      this.justTaught.add(appSessionId);
      this.host.learning()?.typed(appSessionId, promptHash(text), since);
    }
  }

  /** An agent works, so a pass that is running makes way and starts over later. */
  interrupt(): void {
    clearTimeout(this.settling);
    this.settling = undefined;
    this.host.learning()?.interrupt();
  }

  /** A chat came to rest. The first one to do so sets when the pass runs. */
  chatSettled(): void {
    const learning = this.host.learning();
    if (this.settling || !learning?.asks || Object.keys(learning.waiting).length === 0) return;
    this.settling = setTimeout(() => {
      this.settling = undefined;
      void this.run(learning).catch((error: unknown) => {
        console.error(`Could not learn from finished chats: ${errMsg(error)}`);
      });
    }, SETTLES_AFTER);
    this.settling.unref();
  }

  private async run(learning: MemoryLearning): Promise<void> {
    if (this.host.isAgentWorking()) return;
    // Whatever makes this pass stale from here on ends it: a turn, a changed setting, closing.
    const signal = learning.start();
    await this.host.whenHistoryKnown();
    if (isOver(signal)) return;
    for (const [workspaceKey, chats] of this.waitingByWorkspace(learning)) {
      await this.learnFrom(learning, workspaceKey, chats, signal);
      if (isOver(signal)) return;
    }
  }

  private waitingByWorkspace(learning: MemoryLearning): Map<string | null, SessionSummary[]> {
    const workspaces = new Map<string | null, SessionSummary[]>();
    const unreadable: string[] = [];
    for (const appSessionId of Object.keys(learning.waiting)) {
      const chat = this.host.chat(appSessionId);
      // A chat an agent started is that agent's work, not the user's.
      if (!chat || !this.host.isOwnChat(chat) || !this.host.mayRead(chat.cwd)) {
        unreadable.push(appSessionId);
        continue;
      }
      const key = workspaceKeyOf(chat.workspaceKind === 'none' ? null : chat.cwd);
      workspaces.set(key, [...(workspaces.get(key) ?? []), chat]);
    }
    if (unreadable.length > 0) learning.caughtUp(unreadable);
    return workspaces;
  }

  private async learnFrom(
    learning: MemoryLearning,
    workspaceKey: string | null,
    chats: readonly SessionSummary[],
    signal: AbortSignal,
  ): Promise<void> {
    const messages = await this.read(learning.waiting, chats, signal);
    const { asks } = learning;
    if (!messages || !asks || isOver(signal) || this.host.isAgentWorking()) return;
    // With one question full, what did not fit in it stays waiting.
    const isAll = messages.length < MOST_MESSAGES;
    const caughtUp = () => {
      learning.caughtUp(
        chats.map(({ appSessionId }) => appSessionId),
        isAll ? undefined : new Set(messages.map(({ prompt }) => prompt)),
      );
    };
    if (messages.length === 0) {
      caughtUp();
      return;
    }
    if (!learning.countRun()) return;
    const isUsedThere = chats.some(({ provider }) => provider === asks.provider);
    let answer: ProviderAnswer;
    try {
      const prompt = learningPrompt({ ...learning.material(workspaceKey), messages });
      answer = await this.host.ask(
        asks.provider,
        {
          cwd: workspaceKey && isUsedThere && existsSync(workspaceKey) ? workspaceKey : tmpdir(),
          modelId: asks.modelId,
          instructions: LEARNING_INSTRUCTIONS,
          prompt,
        },
        AbortSignal.any([signal, AbortSignal.timeout(ANSWERS_WITHIN)]),
      );
    } catch (error) {
      if (!isOver(signal)) learning.finish({ tokens: 0, error: errMsg(error) });
      return;
    }
    if (isOver(signal)) return;
    const { tokens } = answer;
    // A subagent or a voice turn can start without ending the pass, and may be changing memory.
    if (this.host.isAgentWorking() || learning.asks?.modelId !== asks.modelId) {
      learning.finish({
        tokens,
        error: 'Something changed meanwhile, so the next run reads again.',
      });
      return;
    }
    let changes: LearnedChange[];
    try {
      changes = supportedChanges(answer.text, messages);
    } catch (error) {
      console.error(`Could not use what the learning pass answered: ${errMsg(error)}`);
      learning.finish({ tokens, error: 'The model gave an answer DROIDEX could not use.' });
      return;
    }
    caughtUp();
    const title = (id: string) => this.host.chat(id)?.title ?? '';
    learning.finish({ ...learning.learn(changes, workspaceKey, title), tokens });
  }

  /** Undefined when there is no history to read them from, or the pass ended. */
  private async read(
    waiting: Readonly<Record<string, TypedPrompts>>,
    chats: readonly SessionSummary[],
    signal: AbortSignal,
  ): Promise<TypedMessage[] | undefined> {
    const history = this.host.history();
    // The index reads an open chat's transcript only when told where it is.
    const open = chats.flatMap(({ providerSessionId }) => {
      const path = providerSessionId && this.host.liveSessionFile(providerSessionId);
      return path ? [{ providerSessionId, path }] : [];
    });
    if (open.length > 0) await history.reconcileSessionFilePaths?.(open);
    const wanted = chats.map(({ appSessionId }) => ({ appSessionId, ...waiting[appSessionId] }));
    while (!isOver(signal)) {
      const reply = await history.typedMessages?.(wanted);
      if (!reply) return undefined;
      if (!reply.pending) return reply.messages;
    }
    return undefined;
  }
}
