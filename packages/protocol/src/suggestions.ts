import type { AnsweringProvider } from './providers.js';

/** What the user is likely to send next, guessed from the turn that just ended. */
export interface PromptPrediction {
  /** Absent when the chat's harness made no guess and another model did. */
  turnId?: string;
  text: string;
}

export interface SuggestionSettings {
  /** Shows a predicted next prompt in an open chat's empty composer. */
  predictions: boolean;
  /** Guesses for a harness that cannot. Null leaves those chats without. */
  predictionModel: PredictionModel | null;
  /** Shows work left open in a workspace's chats on its new chat screen. */
  tasks: boolean;
  /** Repository folders whose chats are never read, nor sent to the prediction model. */
  leftOut: string[];
  /** When all found tasks were last forgotten. A window's copy from before then no longer holds. */
  tasksForgottenAt: number;
}

export interface PredictionModel {
  provider: AnsweringProvider;
  modelId: string;
}

/** Why a task counts as open: put off, an unfinished plan, a promise, something in its way, or broken. */
export type SuggestedTaskKind = 'deferred' | 'plan' | 'promise' | 'blocker' | 'broken';

export interface SuggestedTask {
  /** The same for the same work after the history index is rebuilt. */
  key: string;
  kind: SuggestedTaskKind;
  title: string;
  /** The words that say it is open. */
  quote: string;
  /** Whose words they are. Absent when nobody's: a pull request's checks. */
  saidBy?: 'user' | 'agent';
  /** Its pieces, when some are finished already. */
  done: string[];
  left: string[];
  /** The chats it comes from, the one that names it first. */
  sources: SuggestedTaskSource[];
  updatedAt: number;
}

export interface SuggestedTaskSource {
  appSessionId: string;
  title: string;
  /** The message that says so. */
  turnId?: string;
  ts: number;
}

/** A task the user does not want suggested again. */
export interface HiddenTask {
  workspace: string;
  key: string;
  title: string;
}

export type SuggestionsCommand =
  | {
      type: 'suggestions.configure';
      change: Partial<Pick<SuggestionSettings, 'predictions' | 'predictionModel' | 'tasks'>>;
    }
  /** Stops reading the chats of this folder's repository, or reads them again. */
  | { type: 'suggestions.leaveOut'; cwd: string; leftOut: boolean }
  /** The chat's composer holds something, so it wants no prediction until it is empty again. */
  | { type: 'suggestions.drafting'; appSessionId: string; drafting: boolean }
  | { type: 'suggestions.dismissPrediction'; appSessionId: string }
  /** A new chat screen shows this folder. Its tasks follow, and again each time they change. */
  | { type: 'suggestions.showTasks'; cwd: string }
  | { type: 'suggestions.hideTask'; cwd: string; key: string }
  | { type: 'suggestions.restoreTask'; workspace: string; key: string }
  | { type: 'suggestions.listHidden' }
  /** Forgets every task found and every task hidden. Chats stay as they are. */
  | { type: 'suggestions.clear' };

export type SuggestionsEvent =
  /** Sent on each change and to a window that connects. */
  | { type: 'suggestions.settings'; settings: SuggestionSettings }
  /** Null takes the chat's prediction back. Never part of its transcript. */
  | {
      type: 'suggestions.prediction';
      appSessionId: string;
      prediction: PromptPrediction | null;
    }
  /** At most three, best first. */
  | { type: 'suggestions.tasks'; cwd: string; tasks: SuggestedTask[] }
  | { type: 'suggestions.hidden'; tasks: HiddenTask[] };
