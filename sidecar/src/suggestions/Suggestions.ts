import type { ServerEvent, SessionSummary, SuggestionsCommand } from '@droidex/protocol';
import type { ProviderSession } from '../providers/session.js';
import { PromptPredictions } from './promptPredictions.js';
import { SuggestionSettingsFile } from './suggestionSettings.js';
import { SuggestedTasks, workspaceOf, type SuggestedTasksHost } from './tasks/SuggestedTasks.js';

interface OpenChat {
  summary: SessionSummary;
  session: ProviderSession;
}

export interface SuggestionsHost extends Omit<SuggestedTasksHost, 'wants'> {
  /** The user has this chat in front of them and types into it. */
  canType: (appSessionId: string) => boolean;
  openChats: () => Iterable<OpenChat>;
}

/** Everything DROIDEX suggests, and the user's switches for it. */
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

  constructor(private readonly host: SuggestionsHost) {
    this.tasks = new SuggestedTasks({
      ...host,
      wants: (workspace) =>
        this.settings.current.tasks && !this.settings.current.leftOut.includes(workspace),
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
        const { leftOut } = command.change;
        const saved = this.settings.change({
          ...command.change,
          ...(leftOut ? { leftOut: [...new Set(leftOut.map(workspaceOf))] } : {}),
        });
        this.predictionsWantedChanged();
        if (command.change.tasks !== undefined || leftOut)
          this.tasks.settingsChanged(this.settings.current.leftOut);
        this.announce();
        await saved;
        return;
      }
      case 'suggestions.showTasks':
        this.tasks.show(command.cwd);
        return;
      case 'suggestions.hideTask':
        this.tasks.hide(command.cwd, command.key, command.choice);
        return;
      case 'suggestions.restoreTask':
        this.tasks.restore(command.workspace, command.key);
        return;
      case 'suggestions.listHidden':
        this.host.emit({ type: 'suggestions.hidden', tasks: this.tasks.hidden() });
        return;
      case 'suggestions.clear':
        await this.tasks.clear();
    }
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
    if (event.type === 'session.updated' && event.session.streaming)
      this.predictions.drop(event.session.appSessionId);
    if (event.type === 'pr_watch.updated') this.tasks.pullRequestsChanged();
    if (event.type === 'session.closed') {
      this.predictions.drop(event.appSessionId);
      this.drafting.delete(event.appSessionId);
    }
  }

  /** The prompt is on its way, and the turn may take a while to start. */
  sent(appSessionId: string): void {
    this.predictions.drop(appSessionId);
  }

  turnStarting({ summary, session }: OpenChat): void {
    session.allowPredictions?.(this.wantsPrediction(summary.appSessionId));
  }

  turnEnded({ summary, session }: OpenChat, isAnswered: boolean): void {
    if (isAnswered) void this.predictions.turnAnswered(summary.appSessionId, session);
    this.tasks.turnEnded(summary, session.providerSessionId);
  }

  close(): void {
    this.tasks.close();
  }

  /** What is on screen changed, a draft began or ended, or the switch moved. */
  predictionsWantedChanged(): void {
    this.predictions.dropUnwanted();
    for (const chat of this.host.openChats()) this.turnStarting(chat);
  }

  private wantsPrediction(appSessionId: string): boolean {
    return (
      this.settings.current.predictions &&
      !this.drafting.has(appSessionId) &&
      this.host.canType(appSessionId)
    );
  }
}
