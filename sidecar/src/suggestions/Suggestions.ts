import { tmpdir } from 'node:os';
import {
  SMALL_MODEL_PROVIDERS,
  type AnsweringProvider,
  type LastGuess,
  type PredictionModel,
  type ProviderKind,
  type ServerEvent,
  type SessionSummary,
  type SuggestionsCommand,
  type TranscriptEvent,
  type SuggestionSettings,
} from '@droidex/protocol';
import { errMsg } from '../errors.js';
import { pathWithin } from '../filesystemPaths.js';
import { isBotSummary } from '../ownedSession.js';
import { classifyHarnessFailure } from '../projects/harnessFailures.js';
import type { ProviderSession } from '../providers/session.js';
import type { TypedTurn } from '../PrimaryTurnState.js';
import { userPromptDisplay } from '../sessionTranscriptParser.js';
import { LearningPass, type LearningPassHost } from './LearningPass.js';
import {
  EVENTS_READ,
  exchangesIn,
  lastExchangeIn,
  withoutSecrets,
  type Conversation,
  type Exchange,
} from './exchanges.js';
import { HabitLearner } from './habits/HabitLearner.js';
import { HABIT_INSTRUCTIONS } from './habits/habitQuestion.js';
import { PREDICTION_WORDING, predictionQuestion, predictionsIn } from './predictionPrompt.js';
import { PromptPredictions, type Guess } from './promptPredictions.js';
import { BotTasks, type BotTasksHost } from './botTasks/BotTasks.js';
import { SuggestionSettingsFile } from './suggestionSettings.js';
import { IdeaReader, type AskedModel, type IdeaReaderHost } from './tasks/IdeaReader.js';
import { SuggestedTasks, workspaceOf, type SuggestedTasksHost } from './tasks/SuggestedTasks.js';
import { mayHoldSecret } from './tasks/taskSignals.js';
import type { TaskSuggester } from './tasks/taskTools.js';
import { promptHash } from './tasks/typedMessages.js';

interface OpenChat {
  summary: SessionSummary;
  session: ProviderSession;
}

type AnsweredTurn = Pick<TypedTurn, 'prompt' | 'reportReply'>;

/**
 * What Bot said last, with nothing after it. Bot keeps its own conversation: a
 * transcript holds only one of the sessions it ran in, and what DROIDEX told it there.
 */
export interface BotReply {
  messageId: string;
  at: number;
  /** The session Bot runs in now, which the window knows its chat by. */
  appSessionId: string;
  provider: ProviderKind;
  /** It is at work, or has a message of the user's to answer. */
  isBusy: boolean;
  read: () => {
    exchanges: Exchange[];
    work: string[];
    /** Where that work is done. */
    folders: ReadonlySet<string>;
  };
}

// Someone looking through old chats is not about to go on with them.
const READ_BACK_MS = 3 * 24 * 60 * 60 * 1_000;

export type SuggestionsHost = Omit<SuggestedTasksHost, 'wants' | 'changed'> &
  Pick<BotTasksHost, 'automations'> &
  Omit<LearningPassHost, 'mayRead'> &
  Pick<IdeaReaderHost, 'isChatWorking' | 'isAutomationRun'> & {
    /** The harness is installed and signed in. */
    isReady: (provider: AnsweringProvider) => boolean;
    /** The newest events of a chat's transcript, oldest first. */
    transcriptTail: (appSessionId: string, limit: number) => Promise<TranscriptEvent[]>;
    /** The chats the user has, with their composers, in front of them. */
    inFront: () => readonly string[];
  };

/** Everything DROIDEX takes from the user's chats to suggest or remember, and the switches for it. */
export class Suggestions {
  private readonly settings = new SuggestionSettingsFile();
  // Chats whose composer already holds something.
  private readonly drafting = new Set<string>();
  private readonly predictions = new PromptPredictions({
    inFront: () => this.host.inFront().filter((appSessionId) => !this.drafting.has(appSessionId)),
    readBack: (appSessionId) => this.readBack(appSessionId),
    publish: (appSessionId, [prediction = null, ...others]) => {
      this.host.emit({ type: 'suggestions.prediction', appSessionId, prediction, others });
    },
    ended: (guess) => {
      // Two chats' guesses may end in the other order.
      if (this.lastGuess && this.lastGuess.askedAt > guess.askedAt) return;
      this.lastGuess = guess;
      this.host.emit({ type: 'suggestions.lastGuess', lastGuess: guess });
    },
  });
  private lastGuess?: LastGuess;
  private botReply?: BotReply;

  readonly tasks: SuggestedTasks;
  readonly botTasks: BotTasks;
  readonly chatSource: Pick<
    SuggestionsHost,
    | 'chats'
    | 'organization'
    | 'isOwnChat'
    | 'isAutomationRun'
    | 'whenHistoryKnown'
    | 'history'
    | 'liveSessionFile'
  >;
  private readonly learning: LearningPass;
  private readonly reader: IdeaReader;
  private readonly habits: HabitLearner;

  constructor(private readonly host: SuggestionsHost) {
    this.chatSource = host;
    const wants = (workspace: string) => this.settings.current.tasks && !this.isLeftOut(workspace);
    this.tasks = new SuggestedTasks({
      ...host,
      wants,
      changed: () => {
        this.botTasks.publish();
      },
    });
    this.botTasks = new BotTasks({ ...host, wants }, this.tasks);
    this.reader = new IdeaReader(
      {
        ...host,
        wants,
        settings: () => this.settings.current,
        asks: () => this.modelFor(this.settings.current.taskSearchModel),
      },
      this.tasks,
    );
    const mayRead = (cwd: string) => this.mayRead(cwd);
    this.learning = new LearningPass({ ...host, mayRead });
    this.habits = new HabitLearner(
      {
        ...host,
        mayRead,
        isOn: () => {
          const { predictions, botPredictions, learnHabits } = this.settings.current;
          return (predictions || botPredictions) && learnHabits;
        },
        asks: (chat) => this.modelFor(this.settings.current.predictionModel, chat?.provider),
        changed: (habits) => {
          host.emit({ type: 'suggestions.habits', habits });
        },
      },
      promptHash(PREDICTION_WORDING + HABIT_INSTRUCTIONS),
    );
  }

  async handle(command: SuggestionsCommand): Promise<void> {
    switch (command.type) {
      case 'suggestions.dismissPrediction':
        this.predictions.drop(command.appSessionId);
        return;
      case 'suggestions.drafting':
        if (command.drafting) this.drafting.add(command.appSessionId);
        else {
          this.drafting.delete(command.appSessionId);
          this.predictions.inFrontChanged();
        }
        return;
      case 'suggestions.configure': {
        const { tasks, taskSearch, taskSearchModel, suggestTeammates, ...predictions } =
          command.change;
        if (tasks !== undefined) await this.changeAndForget({ tasks });
        if (taskSearch !== undefined || taskSearchModel !== undefined) {
          this.reader.stop();
          const saved = this.settings.change({
            ...(taskSearch !== undefined && { taskSearch }),
            ...(taskSearchModel !== undefined && { taskSearchModel }),
          });
          this.announce();
          await saved;
        }
        if (suggestTeammates !== undefined) {
          const saved = this.settings.change({ suggestTeammates });
          this.announce();
          await saved;
        }
        if (Object.keys(predictions).length === 0) return;
        const saved = this.settings.change(predictions);
        // Those on their way or still to come would ask the model that was just switched off.
        this.predictions.startOver();
        this.habits.stop();
        this.announce();
        await saved;
        return;
      }
      case 'suggestions.leaveOut': {
        const workspace = workspaceOf(command.cwd);
        const others = this.settings.current.leftOut.filter((other) => other !== workspace);
        this.learning.interrupt();
        this.predictions.startOver();
        if (command.leftOut) this.habits.forgetSources();
        await this.changeAndForget({ leftOut: command.leftOut ? [...others, workspace] : others });
        return;
      }
      case 'suggestions.showTasks':
        this.tasks.show(command.cwd);
        return;
      case 'suggestions.showBotTasks':
        void this.botTasks.show();
        return;
      case 'suggestions.hideTask':
        if (!this.botTasks.hide(command.cwd, command.key))
          this.tasks.hide(command.cwd, command.key);
        return;
      case 'suggestions.restoreTask':
        this.botTasks.restore(command.workspace, command.key);
        return;
      case 'suggestions.listHidden':
        this.tasks.listHidden();
        return;
      case 'suggestions.listHabits':
        this.habits.list();
        return;
      case 'suggestions.removeHabit':
        this.habits.remove(command.habit);
        this.predictions.startOver();
        return;
      case 'suggestions.clearHabits':
        this.habits.clear();
        this.predictions.startOver();
        return;
      case 'suggestions.clear':
        this.habits.clear();
        this.predictions.startOver();
        // Every window hears of it, whatever becomes of the history worker's part.
        await Promise.all([this.tasks.clearRecords(), this.changeAndForget({})]);
    }
  }

  /** Found tasks no longer hold, neither here nor in any window's copy. */
  private async changeAndForget(change: Partial<SuggestionSettings>): Promise<void> {
    const saved = this.settings.change({ ...change, tasksForgottenAt: Date.now() });
    this.reader.stop();
    this.tasks.forget();
    this.botTasks.forget();
    this.announce();
    await saved;
  }

  /** Each window answers with the draft it holds, so what was known before is dropped. */
  windowConnected(): void {
    this.drafting.clear();
    this.announce();
  }

  /** Said to every window, after it was told that the app is connected. */
  connected(): void {
    this.predictions.showAgain();
    if (this.lastGuess)
      this.host.emit({ type: 'suggestions.lastGuess', lastGuess: this.lastGuess });
  }

  private announce(): void {
    this.host.emit({ type: 'suggestions.settings', settings: this.settings.current });
  }

  /** Any turn, whoever started it, makes the last one's prediction stale. Not so with Bot, which often works without a word. */
  observe(event: ServerEvent): void {
    if (event.type === 'session.updated') {
      if (event.session.streaming) {
        if (!isBotSummary(event.session)) this.predictions.drop(event.session.appSessionId);
        this.learning.interrupt();
      } else this.learning.chatSettled();
    }
    if (event.type === 'pr_watch.updated') {
      this.tasks.pullRequestsChanged();
      this.botTasks.publish();
    }
    // Automatic had no harness to ask before this.
    if (event.type === 'provider.status') this.inFrontChanged();
  }

  /** The user's prompt is on its way, and the turn may take a while to start. */
  sent(appSessionId: string, typed: string | undefined): void {
    this.predictions.drop(appSessionId);
    if (!typed) return;
    this.learning.typed(appSessionId, typed, Date.now());
    this.habits.typed(appSessionId, typed);
  }

  /** The user opened this chat with this prompt. */
  opened(appSessionId: string, prompt: string, isTyped = false): void {
    // An agent's brief is not the user's own words.
    if (!this.tasks.started(appSessionId, prompt) && isTyped)
      this.learning.typed(appSessionId, prompt, 0);
  }

  turnEnded(
    { summary, session }: OpenChat,
    isAnswered: boolean,
    turn: AnsweredTurn | undefined,
  ): void {
    if (isAnswered)
      void this.predictions.turnAnswered(summary.appSessionId, this.guessFor(summary, turn));
    this.tasks.turnEnded(summary, session.providerSessionId);
  }

  /** After every change to what Bot keeps. A guess stands for as long as nothing follows the message it is about. */
  botChanged(reply: BotReply | undefined): void {
    const last = this.botReply;
    this.botReply = reply;
    if (last && last.messageId !== reply?.messageId) this.predictions.forget(last.appSessionId);
    if (reply) this.predictions.lookAt(reply.appSessionId);
  }

  /** Whether Bot may look at recent chat titles to offer teammates. */
  get suggestTeammates(): boolean {
    return this.settings.current.suggestTeammates;
  }

  /** Whether chats in `cwd` may be read for suggestions and teammate offers. */
  mayRead(cwd: string): boolean {
    return !this.isLeftOut(workspaceOf(cwd));
  }

  /** For the agents of chats in this folder, unless the user wants no suggested tasks there. */
  taskSuggester(cwd: string | undefined): TaskSuggester | undefined {
    if (!cwd || !this.settings.current.tasks || this.isLeftOut(workspaceOf(cwd))) return undefined;
    return this.tasks;
  }

  close(): void {
    this.learning.interrupt();
    this.reader.close();
    this.habits.close();
    this.tasks.close();
  }

  /** The user came to a chat or left one. */
  inFrontChanged(): void {
    const arrive = () => {
      this.predictions.inFrontChanged();
    };
    // Without a history the replies of this run still get theirs.
    void this.host.whenHistoryKnown().then(arrive, arrive);
  }

  /** The one the user chose, or else a small one: of this harness if it has one, or of another that is signed in. */
  private modelFor(chosen: PredictionModel | null, own?: ProviderKind): AskedModel | undefined {
    if (chosen) return chosen;
    const provider =
      SMALL_MODEL_PROVIDERS.find((able) => able === own) ??
      SMALL_MODEL_PROVIDERS.find((able) => this.host.isReady(able));
    return provider && { provider };
  }

  /** A reply from before the app started, or before a setting changed, and any of Bot's. */
  private readBack(appSessionId: string): Guess | undefined {
    if (this.botReply?.appSessionId === appSessionId) return this.guessAfterBot(this.botReply);
    const chat = this.host.chat(appSessionId);
    if (!chat || chat.streaming || chat.phase === 'failed') return undefined;
    return Date.now() - chat.updatedAt < READ_BACK_MS ? this.guessFor(chat) : undefined;
  }

  private guessAfterBot({ at, provider, isBusy, read }: BotReply): Guess | undefined {
    if (!this.settings.current.botPredictions || isBusy) return undefined;
    if (Date.now() - at >= READ_BACK_MS) return undefined;
    const { exchanges, work, folders } = read();
    const last = exchanges.at(-1);
    // What Bot says may be about any of its work.
    if (!last || [...folders].some((folder) => this.isLeftOut(workspaceOf(folder))))
      return undefined;
    const conversation = {
      last,
      earlier: withoutSecrets(exchanges.slice(0, -1)),
      work: work.filter((line) => !mayHoldSecret(line)),
    };
    return this.guess(provider, tmpdir(), () => Promise.resolve(conversation));
  }

  /** Without a turn the user typed, the chat itself says what they asked for last. */
  private guessFor(chat: SessionSummary, turn?: AnsweredTurn): Guess | undefined {
    // A Project works through its own chats.
    if (!this.settings.current.predictions || chat.projectTools) return undefined;
    if (!turn?.prompt && !this.host.isOwnChat(chat)) return undefined;
    // Not a worktree's own folder: Claude Code tells the model more about one, and Haiku guesses worse.
    const workspace = workspaceOf(chat.cwd);
    if (this.isLeftOut(workspace)) return undefined;
    return this.guess(chat.provider, workspace, async () => {
      if (!turn?.prompt && (await this.host.isAutomationRun(chat.appSessionId))) return undefined;
      // A typed turn can do without what came earlier when the transcript cannot be read.
      const events = await this.host.transcriptTail(chat.appSessionId, EVENTS_READ).catch(() => []);
      const last = turn?.prompt
        ? { prompt: userPromptDisplay(turn.prompt).text, reply: turn.reportReply }
        : lastExchangeIn(events);
      return last && { last, earlier: exchangesIn(events).slice(0, -1) };
    });
  }

  /** Asks the model about a chat of the harness `own`, which has its settings in `cwd`. */
  private guess(
    own: ProviderKind,
    cwd: string,
    read: () => Promise<Conversation | undefined>,
  ): Guess | undefined {
    const model = this.modelFor(this.settings.current.predictionModel, own);
    if (!model) return undefined;
    const { provider, modelId, effort } = model;
    return async (signal) => {
      try {
        const chat = await read();
        // The model may belong to another company than the chat's own.
        if (!chat?.last.reply || mayHoldSecret(chat.last.prompt) || mayHoldSecret(chat.last.reply))
          return undefined;
        const question = {
          cwd: provider === own ? cwd : tmpdir(),
          modelId,
          effort,
          ...predictionQuestion(provider, chat, this.habits.habits),
        };
        return predictionsIn((await this.host.ask(provider, question, signal)).text, chat);
      } catch (error) {
        if (!signal.aborted) console.error(`Could not predict a prompt: ${errMsg(error)}`);
        // The harness's own words stay in the log: Settings must not show any of the chat.
        const failure = classifyHarnessFailure({ harness: provider, error });
        const isKnown = failure && failure.kind !== 'unknown';
        return { outcome: 'failed', ...(isKnown && { reason: failure.summary }) };
      }
    };
  }

  /** A repository inside a skipped folder is skipped with it. */
  private isLeftOut(workspace: string): boolean {
    return this.settings.current.leftOut.some((skipped) => pathWithin(skipped, workspace));
  }
}
