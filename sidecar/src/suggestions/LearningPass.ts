import type { ProviderKind, SessionSummary } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { HistoryPersistence } from '../HistoryPersistence.js';
import {
  LEARNING_INSTRUCTIONS,
  learningPrompt,
  supportedChanges,
  type TypedMessage,
} from '../library/learnedMemories.js';
import { workspaceKeyOf } from '../library/LibraryMemory.js';
import type { MemoryLearning } from '../library/memoryLearning.js';
import type { ProviderAnswer, ProviderQuestion } from '../providers/session.js';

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

/**
 * Memory upkeep's learning pass: once no agent is working, one small model
 * reads what the user typed since the last pass and says what memory should
 * learn. Each repository is one question, and most need none.
 */
export class LearningPass {
  private settling?: NodeJS.Timeout;
  private isRunning = false;

  constructor(private readonly host: LearningPassHost) {}

  typed(appSessionId: string, since: number): void {
    this.host.learning()?.typed(appSessionId, since);
  }

  /** An agent starts working, so a pass that is running makes way and starts over later. */
  turnStarting(): void {
    clearTimeout(this.settling);
    this.host.learning()?.interrupt();
  }

  turnEnded(): void {
    clearTimeout(this.settling);
    const learning = this.host.learning();
    if (!learning?.asks || Object.keys(learning.waiting).length === 0) return;
    this.settling = setTimeout(() => {
      void this.run().catch((error: unknown) => {
        console.error(`Could not learn from finished chats: ${errMsg(error)}`);
      });
    }, SETTLES_AFTER);
    this.settling.unref();
  }

  close(): void {
    clearTimeout(this.settling);
    this.host.learning()?.interrupt();
  }

  private async run(): Promise<void> {
    const learning = this.host.learning();
    if (!learning || this.isRunning) return;
    this.isRunning = true;
    try {
      await this.host.whenHistoryKnown();
      for (const [workspaceKey, chats] of this.waitingByWorkspace(learning)) {
        if (!learning.asks || this.host.isAgentWorking()) return;
        await this.learnFrom(learning, workspaceKey, chats);
      }
    } finally {
      this.isRunning = false;
    }
  }

  private waitingByWorkspace(learning: MemoryLearning): Map<string | null, SessionSummary[]> {
    const workspaces = new Map<string | null, SessionSummary[]>();
    const unreadable: string[] = [];
    for (const appSessionId of Object.keys(learning.waiting)) {
      const chat = this.host.chat(appSessionId);
      // What an agent asked of a chat it started is not the user's word.
      if (!chat || chat.startedBy || !this.host.isOwnChat(chat) || !this.host.mayRead(chat.cwd)) {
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
  ): Promise<void> {
    const messages = await this.read(learning.waiting, chats);
    const { asks } = learning;
    if (!messages || !asks || this.host.isAgentWorking()) return;
    const ids = chats.map(({ appSessionId }) => appSessionId);
    if (messages.length === 0) {
      learning.caughtUp(ids);
      return;
    }
    const signal = learning.begin();
    if (!signal) return;
    let answer: ProviderAnswer;
    try {
      const prompt = learningPrompt({ ...learning.material(workspaceKey), messages });
      answer = await this.host.ask(
        asks.provider,
        { modelId: asks.modelId, instructions: LEARNING_INSTRUCTIONS, prompt },
        AbortSignal.any([signal, AbortSignal.timeout(ANSWERS_WITHIN)]),
      );
    } catch (error) {
      // The chats stay waiting for the next pass.
      if (!signal.aborted) learning.finish({ tokens: 0, error: errMsg(error) });
      return;
    }
    if (signal.aborted) return;
    learning.caughtUp(ids);
    learning.finish(this.apply(learning, workspaceKey, messages, answer));
  }

  private apply(
    learning: MemoryLearning,
    workspaceKey: string | null,
    messages: readonly TypedMessage[],
    { text, tokens }: ProviderAnswer,
  ): Parameters<MemoryLearning['finish']>[0] {
    try {
      const changes = supportedChanges(text, messages);
      const title = (id: string) => this.host.chat(id)?.title ?? '';
      return { ...learning.learn(changes, workspaceKey, title), tokens };
    } catch (error) {
      console.error(`Could not use what the learning pass answered: ${errMsg(error)}`);
      return { tokens, error: 'The model gave an answer DROIDEX could not use.' };
    }
  }

  /** Null when there is no history to read them from. */
  private async read(
    waiting: Readonly<Record<string, number>>,
    chats: readonly SessionSummary[],
  ): Promise<TypedMessage[] | null> {
    const history = this.host.history();
    // The index reads an open chat's transcript only when told where it is.
    const open = chats.flatMap(({ providerSessionId }) => {
      const path = providerSessionId && this.host.liveSessionFile(providerSessionId);
      return path ? [{ providerSessionId, path }] : [];
    });
    if (open.length > 0) await history.reconcileSessionFilePaths?.(open);
    const typed = await history.typedMessages?.(
      chats.map(({ appSessionId }) => ({ appSessionId, since: waiting[appSessionId] })),
    );
    return typed ?? null;
  }
}
