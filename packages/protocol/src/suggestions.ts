import type { AnsweringProvider } from './harnessLists.js';
import type { ReasoningEffort } from './sessions.js';

/** How often a model looks for tasks by itself in a repository the user works in. */
export const TASK_SEARCHES = ['off', 'daily', 'weekly'] as const;

export type TaskSearchPeriod = (typeof TASK_SEARCHES)[number];

export interface SuggestionSettings {
  /** Shows a predicted next prompt in an open chat's empty composer. */
  predictions: boolean;
  /** The same in Bot's own chat. */
  botPredictions: boolean;
  /** Guesses in every chat. Null uses a small model, of the chat's own harness where it has one. */
  predictionModel: PredictionModel | null;
  /** Learns the user's habits from what they typed, and sends them along with each guess. */
  learnHabits: boolean;
  /** Lets Bot offer a teammate when the same kind of work keeps coming back in recent chats. */
  suggestTeammates: boolean;
  /** Shows work left open in a workspace's chats on its new chat screen. */
  tasks: boolean;
  taskSearch: TaskSearchPeriod;
  /** Null is a small model of a harness that is signed in. */
  taskSearchModel: PredictionModel | null;
  /** Repository folders whose chats are never read, nor sent to the prediction model. */
  leftOut: string[];
  /** When all found tasks were last forgotten. A window's copy from before then no longer holds. */
  tasksForgottenAt: number;
}

export interface PredictionModel {
  provider: AnsweringProvider;
  modelId: string;
  /** Absent asks for little or none, as each harness's question file says. */
  effort?: ReasoningEffort;
}

/** How a guess at the next prompt ended. `dropped` is one the chat or a setting overtook. */
export const GUESS_OUTCOMES = ['shown', 'nothing', 'tooLong', 'late', 'dropped', 'failed'] as const;

/** What Settings says of the latest guess. Never a word of the chat, nor of the guess. */
export interface LastGuess {
  askedAt: number;
  outcome: (typeof GUESS_OUTCOMES)[number];
  /** Why it failed, in plain words, when that is known. */
  reason?: string;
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
  /** The whole brief, when an agent wrote one for this task. */
  prompt?: string;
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

/** What one of Bot's tasks is about. A `brief` is one Bot wrote down itself. */
export const BOT_TASK_KINDS = [
  'branch',
  'pullRequest',
  'review',
  'security',
  'automation',
  'watch',
  'tidy',
  'brief',
] as const;

export type BotTaskKind = (typeof BOT_TASK_KINDS)[number];

/** What Bot would do about a task, for the user to read before they start it. */
export interface BotTaskOutline {
  /** In its own voice, a sentence or two. */
  summary: string;
  steps: string[];
}

/** What a task is about, to open: a page on the web, or a chat here. */
export type BotTaskSource = { label: string; url: string } | { label: string; chat: string };

/** Something Bot could take on, found on GitHub, on this Mac or by Bot. Not what a chat left open. */
export interface BotSuggestedTask {
  workspace: string;
  /** Unique only together with the workspace. */
  key: string;
  kind: BotTaskKind;
  /** An order to Bot. */
  title: string;
  /** The fact behind it, in a line. */
  why: string;
  /** Something is broken or held up now. */
  isUrgent: boolean;
  /** Absent from what Bot wrote down before it was asked for one. */
  outline?: BotTaskOutline;
  sources: BotTaskSource[];
  /** When Bot wrote it down. Absent for what DROIDEX found, which it checks again every few minutes. */
  notedAt?: number;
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
      change: Partial<
        Pick<
          SuggestionSettings,
          | 'predictions'
          | 'botPredictions'
          | 'suggestTeammates'
          | 'predictionModel'
          | 'learnHabits'
          | 'tasks'
          | 'taskSearch'
          | 'taskSearchModel'
        >
      >;
    }
  /** Stops reading the chats of this folder's repository, or reads them again. */
  | { type: 'suggestions.leaveOut'; cwd: string; leftOut: boolean }
  /** The chat's composer holds something, so it wants no prediction until it is empty again. */
  | { type: 'suggestions.drafting'; appSessionId: string; drafting: boolean }
  | { type: 'suggestions.dismissPrediction'; appSessionId: string }
  /** A new chat screen shows this folder. Its tasks follow, and again each time they change. */
  | { type: 'suggestions.showTasks'; cwd: string }
  /** Bot's chat is open. Its tasks follow, and again as they change. Ask every few minutes to have it look again. */
  | { type: 'suggestions.showBotTasks' }
  | { type: 'suggestions.hideTask'; cwd: string; key: string }
  | { type: 'suggestions.restoreTask'; workspace: string; key: string }
  | { type: 'suggestions.listHidden' }
  | { type: 'suggestions.listHabits' }
  /** The habit is not learned again. */
  | { type: 'suggestions.removeHabit'; habit: string }
  | { type: 'suggestions.clearHabits' }
  /** Forgets every task found and every task hidden. Chats stay as they are. */
  | { type: 'suggestions.clear' };

export type SuggestionsEvent =
  /** Sent on each change and to a window that connects. */
  | { type: 'suggestions.settings'; settings: SuggestionSettings }
  /** Null takes the chat's prediction back. Never part of its transcript. */
  | {
      type: 'suggestions.prediction';
      appSessionId: string;
      /** What the user is likely to send next. Null takes back what the chat shows. */
      prediction: string | null;
      /** In Bot's chat, up to two other answers to choose from. Absent from an older sidecar. */
      others?: string[];
    }
  /** Sent as each guess ends and to a window that connects. Kept in memory only. */
  | { type: 'suggestions.lastGuess'; lastGuess: LastGuess }
  /** The lines that go along with each guess, for Settings. */
  | { type: 'suggestions.habits'; habits: string[] }
  /** At most three, best first. */
  | { type: 'suggestions.tasks'; cwd: string; tasks: SuggestedTask[] }
  /** At most five, best first. */
  | { type: 'suggestions.botTasks'; tasks: BotSuggestedTask[] }
  | { type: 'suggestions.hidden'; tasks: HiddenTask[] };
