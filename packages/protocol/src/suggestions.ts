/** What the user is likely to send next, guessed from the turn that just ended. */
export interface PromptPrediction {
  turnId: string;
  text: string;
}

export interface SuggestionSettings {
  /** Shows a predicted next prompt in an open chat's empty composer. */
  predictions: boolean;
}

export type SuggestionsCommand =
  | { type: 'suggestions.configure'; change: Partial<SuggestionSettings> }
  /** The chat's composer holds something, so it wants no prediction until it is empty again. */
  | { type: 'suggestions.drafting'; appSessionId: string; drafting: boolean }
  | { type: 'suggestions.dismissPrediction'; appSessionId: string };

export type SuggestionsEvent =
  /** Sent on each change and to a window that connects. */
  | { type: 'suggestions.settings'; settings: SuggestionSettings }
  /** Null takes the chat's prediction back. Never part of its transcript. */
  | {
      type: 'suggestions.prediction';
      appSessionId: string;
      prediction: PromptPrediction | null;
    };
