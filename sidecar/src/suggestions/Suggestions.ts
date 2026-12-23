import type { ServerEvent, SuggestionsCommand, SuggestionsEvent } from '@droidex/protocol';
import type { ProviderSession } from '../providers/session.js';
import { PromptPredictions } from './promptPredictions.js';
import { SuggestionSettingsFile } from './suggestionSettings.js';

interface OpenChat {
  summary: { appSessionId: string };
  session: ProviderSession;
}

export interface SuggestionsHost {
  emit: (event: SuggestionsEvent) => void;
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

  constructor(private readonly host: SuggestionsHost) {}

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
        const saved = this.settings.change(command.change);
        this.predictionsWantedChanged();
        this.announce();
        await saved;
      }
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

  turnAnswered({ summary, session }: OpenChat): void {
    void this.predictions.turnAnswered(summary.appSessionId, session);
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
