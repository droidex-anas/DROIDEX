import type {
  ServerEvent,
  SessionSummary,
  SuggestionsCommand,
  SuggestionSettings,
} from '@droidex/protocol';
import { errMsg } from '../errors.js';
import { pathWithin } from '../filesystemPaths.js';
import { PREDICTION_PROMPT, predictionIn } from '../providers/predictionPrompt.js';
import type { ProviderSession } from '../providers/session.js';
import type { TypedTurn } from '../PrimaryTurnState.js';
import { userPromptDisplay } from '../sessionTranscriptParser.js';
import { LearningPass, type LearningPassHost } from './LearningPass.js';
import { PromptPredictions, type Guess } from './promptPredictions.js';
import { SuggestionSettingsFile } from './suggestionSettings.js';
import { SuggestedTasks, workspaceOf, type SuggestedTasksHost } from './tasks/SuggestedTasks.js';
import { mayHoldSecret } from './tasks/taskSignals.js';

/** Enough of a long prompt, and of the end of a reply, to know what comes next. */
const PROMPT_READ = 1_000;
const REPLY_READ = 2_000;

interface OpenChat {
  summary: SessionSummary;
  session: ProviderSession;
}

type AnsweredTurn = Pick<TypedTurn, 'prompt' | 'reportReply'>;

export type SuggestionsHost = Omit<SuggestedTasksHost, 'wants'> &
  Omit<LearningPassHost, 'mayRead'> & {
    /** The user has this chat in front of them and types into it. */
    canType: (appSessionId: string) => boolean;
    openChats: () => Iterable<OpenChat>;
  };

/** Everything DROIDEX takes from the user's chats to suggest or remember, and the switches for it. */
export class Suggestions {
  private readonly settings = new SuggestionSettingsFile();
  // Chats whose composer already holds something.
  private readonly drafting = new Set<string>();
  private readonly predictions = new PromptPredictions({
    wanted: (appSessionId) => this.wantsPrediction(appSessionId),
    publish: (appSessionId, prediction) => {
      this.host.emit({ type: 'suggestions.prediction', appSessionId, prediction });
    },
  });

  private readonly tasks: SuggestedTasks;
  private readonly learning: LearningPass;

  constructor(private readonly host: SuggestionsHost) {
    this.tasks = new SuggestedTasks({
      ...host,
      wants: (workspace) => this.settings.current.tasks && !this.isLeftOut(workspace),
    });
    this.learning = new LearningPass({
      ...host,
      mayRead: (cwd) => !this.isLeftOut(workspaceOf(cwd)),
    });
  }

  async handle(command: SuggestionsCommand): Promise<void> {
    switch (command.type) {
      case 'suggestions.dismissPrediction':
        this.predictions.drop(command.appSessionId);
        return;
      case 'suggestions.drafting':
        if (command.drafting) this.drafting.add(command.appSessionId);
        else this.drafting.delete(command.appSessionId);
        this.predictionsWantedChanged();
        return;
      case 'suggestions.configure': {
        const { tasks, ...predictions } = command.change;
        if (tasks !== undefined) await this.changeAndForget({ tasks });
        if (Object.keys(predictions).length === 0) return;
        const saved = this.settings.change(predictions);
        // One on its way may come from the model that was just switched off.
        if (predictions.predictionModel !== undefined) this.predictions.dropAll();
        this.predictionsWantedChanged();
        this.announce();
        await saved;
        return;
      }
      case 'suggestions.leaveOut': {
        const workspace = workspaceOf(command.cwd);
        const others = this.settings.current.leftOut.filter((other) => other !== workspace);
        this.learning.interrupt();
        this.predictions.dropAll();
        await this.changeAndForget({ leftOut: command.leftOut ? [...others, workspace] : others });
        return;
      }
      case 'suggestions.showTasks':
        this.tasks.show(command.cwd);
        return;
      case 'suggestions.hideTask':
        this.tasks.hide(command.cwd, command.key);
        return;
      case 'suggestions.restoreTask':
        this.tasks.restore(command.workspace, command.key);
        return;
      case 'suggestions.listHidden':
        this.tasks.listHidden();
        return;
      case 'suggestions.clear':
        // Every window hears of it, whatever becomes of the history worker's part.
        await Promise.all([this.tasks.clearRecords(), this.changeAndForget({})]);
    }
  }

  /** Found tasks no longer hold, neither here nor in any window's copy. */
  private async changeAndForget(change: Partial<SuggestionSettings>): Promise<void> {
    const saved = this.settings.change({ ...change, tasksForgottenAt: Date.now() });
    this.tasks.forget();
    this.announce();
    await saved;
  }

  /** Each window answers with the draft it holds, so what was known before is dropped. */
  windowConnected(): void {
    this.drafting.clear();
    this.announce();
  }

  private announce(): void {
    this.host.emit({ type: 'suggestions.settings', settings: this.settings.current });
  }

  /** Any turn, whoever started it, makes the last one's prediction stale. */
  observe(event: ServerEvent): void {
    if (event.type === 'session.updated') {
      if (event.session.streaming) {
        this.predictions.drop(event.session.appSessionId);
        this.learning.interrupt();
      } else this.learning.chatSettled();
    }
    if (event.type === 'pr_watch.updated') this.tasks.pullRequestsChanged();
    if (event.type === 'session.closed') {
      this.predictions.drop(event.appSessionId);
      this.drafting.delete(event.appSessionId);
    }
  }

  /** The user's prompt is on its way, and the turn may take a while to start. */
  sent(appSessionId: string, typed: string | undefined): void {
    this.predictions.drop(appSessionId);
    if (typed) this.learning.typed(appSessionId, typed, Date.now());
  }

  /** The user opened this chat with a prompt they typed. */
  opened(appSessionId: string, typed: string): void {
    this.learning.typed(appSessionId, typed, 0);
  }

  turnStarting(chat: OpenChat): void {
    this.allowPrediction(chat);
  }

  turnEnded(chat: OpenChat, isAnswered: boolean, turn: AnsweredTurn | undefined): void {
    const { summary, session } = chat;
    if (isAnswered)
      void this.predictions.turnAnswered(summary.appSessionId, this.guessFor(chat, turn));
    this.tasks.turnEnded(summary, session.providerSessionId);
  }

  close(): void {
    this.learning.interrupt();
    this.tasks.close();
  }

  /** What is on screen changed, a draft began or ended, or the switch moved. */
  predictionsWantedChanged(): void {
    this.predictions.dropUnwanted();
    for (const chat of this.host.openChats()) this.allowPrediction(chat);
  }

  /** The harness's own guess, or one by the model the user chose for a harness that makes none. */
  private guessFor(
    { summary, session }: OpenChat,
    turn: AnsweredTurn | undefined,
  ): Guess | undefined {
    if (session.predictNext) return session.predictNext.bind(session);
    const model = this.settings.current.predictionModel;
    if (!model || !turn?.reportReply || this.isLeftOut(workspaceOf(summary.cwd))) return undefined;
    const prompt = userPromptDisplay(turn.prompt).text;
    const reply = turn.reportReply;
    // That model may belong to another company than the chat's own.
    if (mayHoldSecret(prompt) || mayHoldSecret(reply)) return undefined;
    const question = {
      modelId: model.modelId,
      instructions: PREDICTION_PROMPT,
      prompt: `<user>\n${prompt.slice(0, PROMPT_READ)}\n</user>\n<reply>\n${reply.slice(-REPLY_READ)}\n</reply>`,
    };
    return async (signal) => {
      try {
        const { text } = await this.host.ask(model.provider, question, signal);
        const prediction = predictionIn(text);
        return prediction ? { text: prediction } : undefined;
      } catch (error) {
        if (!signal.aborted) console.error(`Could not predict a prompt: ${errMsg(error)}`);
        return undefined;
      }
    };
  }

  private allowPrediction({ summary, session }: OpenChat): void {
    session.allowPredictions?.(this.wantsPrediction(summary.appSessionId));
  }

  /** A repository inside a skipped folder is skipped with it. */
  private isLeftOut(workspace: string): boolean {
    return this.settings.current.leftOut.some((skipped) => pathWithin(skipped, workspace));
  }

  private wantsPrediction(appSessionId: string): boolean {
    return (
      this.settings.current.predictions &&
      !this.drafting.has(appSessionId) &&
      this.host.canType(appSessionId)
    );
  }
}
