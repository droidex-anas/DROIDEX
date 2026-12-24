/** What the user is likely to send next, guessed from the turn that just ended. */
export interface PromptPrediction {
  turnId: string;
  text: string;
}

export interface SuggestionSettings {
  /** Shows a predicted next prompt in an open chat's empty composer. */
  predictions: boolean;
  /** Shows work left open in a workspace's chats on its new chat screen. */
  tasks: boolean;
  /** Repository folders whose chats are never read for tasks. */
  leftOut: string[];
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

/** How the user put a task away: for now, because it is done, or for good. */
export type SuggestedTaskChoice = 'snoozed' | 'done' | 'dismissed';

export interface HiddenTask {
  workspace: string;
  key: string;
  title: string;
  choice: SuggestedTaskChoice;
}

export type SuggestionsCommand =
  | { type: 'suggestions.configure'; change: Partial<SuggestionSettings> }
  /** The chat's composer holds something, so it wants no prediction until it is empty again. */
  | { type: 'suggestions.drafting'; appSessionId: string; drafting: boolean }
  | { type: 'suggestions.dismissPrediction'; appSessionId: string }
  /** The new chat screen shows this folder; null once it shows none. */
  | { type: 'suggestions.showTasks'; cwd: string | null }
  | { type: 'suggestions.hideTask'; cwd: string; key: string; choice: SuggestedTaskChoice }
  | { type: 'suggestions.restoreTask'; workspace: string; key: string }
  | { type: 'suggestions.listHidden' }
  /** Forgets every task found and every choice made about one. Chats stay as they are. */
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
  /** At most three, best first. Sent when the new chat screen opens on the folder, and as they change. */
  | { type: 'suggestions.tasks'; cwd: string; tasks: SuggestedTask[] }
  /** What was found in any folder no longer holds, and no copy of it may stay. */
  | { type: 'suggestions.forget' }
  | { type: 'suggestions.hidden'; tasks: HiddenTask[] };
