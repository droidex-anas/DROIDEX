// The slices of the Bot wire contract these components draw, in its own words
// (packages/protocol/src/bot.ts on integration/bot). When that file lands
// here, these become imports from it and no component changes.

import type { Autonomy, BotMood, ReasoningEffort } from '@droidex/protocol';
import type { BotAgent, HomeAgent } from './botAgents';

export type CommitmentStatus =
  | 'waiting'
  | 'ready'
  | 'running'
  | 'needs-user'
  | 'paused'
  | 'verified'
  | 'failed'
  | 'cancelled';

export type ChildState = 'starting' | 'running' | 'waiting' | 'idle' | 'stopped' | 'failed';

export type EvidenceState = 'verified' | 'stale' | 'missing' | 'not-verifiable';

/** What only you can say yes to. */
export type GateKind =
  | 'merge-to-main'
  | 'deploy'
  | 'delete'
  | 'spend'
  | 'send-outside'
  | 'change-goal';

export type DecisionState =
  | 'open'
  | 'deferred'
  | 'settling'
  | 'approved'
  | 'denied'
  | 'stale'
  | 'expired';

export interface BotChild {
  chat: string;
  role: 'reader' | 'writer';
  provider: BotAgent;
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
  provider: BotAgent;
  modelId: string;
  effort: ReasoningEffort;
  autonomy: Autonomy;
  included: boolean;
}

/** An agent you are signed in to, and what it can run. */
export interface AgentOption {
  provider: BotAgent;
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
  state: EvidenceState;
  /** What the sidecar read to prove it. */
  fact?: string;
}

export interface BotGate {
  gate: GateKind;
  /** What it wants to do, in a line. */
  action: string;
  command?: string;
  state: DecisionState;
}

export interface BotPullRequest {
  number: number;
  title: string;
  base: string;
  state: 'open' | 'merged' | 'closed';
  checks: { name: string; state: 'passed' | 'failed' | 'pending' }[];
}

/**
 * What the bot itself runs on, as the contract asks for it: a login alone runs
 * its default model, and a model alone runs at its default effort.
 */
export interface BotHomeSettings {
  login: { provider: HomeAgent };
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
}

/** What the bot may hand work to, and where, as the contract keeps it. */
export interface BotDelegation {
  /** A switch per account; one with no entry is on. */
  logins: { login: { provider: BotAgent }; enabled: boolean }[];
  /** The Git checkouts it may work in, as absolute paths. */
  workspaces: string[];
  /** The share of each plan, in percent, past which it starts no work of its own. */
  quotaShare: number;
}

export interface BotQuotaLine {
  provider: BotAgent;
  state: 'below' | 'at-line' | 'stale' | 'unmetered';
  usedPercent?: number;
  /** "Resets at 4 PM", ready to show. */
  resets?: string;
}
