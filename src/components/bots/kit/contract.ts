// What the cards draw, where that is less than, or not yet, what the bot's
// contract holds (packages/protocol/src/wire/bot.ts).

import type {
  Autonomy,
  BotActivityDetail,
  BotCommitmentStatus,
  BotDecisionState,
  BotEvidenceState,
  BotMood,
  ProviderKind,
  ReasoningEffort,
} from '@droidex/protocol';

export type ChildState = BotActivityDetail['children'][number]['state'];
export type CheckState = 'passed' | 'failed' | 'pending' | 'unknown';

export interface BotChild {
  chat: string;
  role: 'reader' | 'writer';
  provider: ProviderKind;
  modelName: string;
  reasoningEffort?: ReasoningEffort;
  state: ChildState;
  title: string;
  /** What it is doing right now, in a few words. */
  now?: string;
}

/** One agent the bot wants to start, with everything you can change before it does. */
export interface DelegationJob {
  id: string;
  title: string;
  /** Why the bot picked this agent and this much reasoning. */
  why: string;
  role: 'reader' | 'writer';
  provider: ProviderKind;
  modelId: string;
  effort: ReasoningEffort;
  autonomy: Autonomy;
  included: boolean;
}

/** An agent you are signed in to, and what it can run. */
export interface AgentOption {
  provider: ProviderKind;
  models: { id: string; name: string; efforts: ReasoningEffort[] }[];
}

/** How much the bot may start without asking. */
export type StartPolicy = 'ask' | 'writers' | 'always';

/** The bot at work in its browser. The page itself is drawn by whoever holds it. */
export interface BotBrowser {
  url: string;
  mood: Extract<BotMood, 'thinking' | 'working' | 'stuck' | 'needs_you' | 'done'>;
  /** Everything it did so far; the last one is what it is doing now. */
  steps: string[];
  /** Where its cursor is, as a share of the page. */
  cursor: { x: number; y: number } | null;
  /** Who is driving: you, after Take over, until you hand it back. */
  control: 'bot' | 'you';
}

export interface BotCriterion {
  id: string;
  text: string;
  state: BotEvidenceState;
  /** What the sidecar read to prove it. */
  fact?: string;
}

/** Something only you can say yes to. */
export interface ApprovalRequest {
  /** What it asks for, in a word or two, such as "Deploy". */
  title: string;
  /** What it wants to do, in a line. */
  action: string;
  command?: string;
  /** Why, in the agent's words. */
  reason?: string;
  state: BotDecisionState;
}

export interface BotPullRequest {
  number: number;
  title: string;
  base: string;
  state: 'open' | 'merged' | 'closed';
  checks: { name: string; state: CheckState }[];
}

export interface GoalView {
  title: string;
  status: BotCommitmentStatus;
  criteria: BotCriterion[];
  blocker?: string;
}
