import type { z } from 'zod/v3';
import type {
  botActivityDetailSchema,
  botActivityRowSchema,
  botCommandSchema,
  botDecisionChoiceSchema,
  botDecisionSchema,
  botDelegationSchema,
  botEventSchema,
  botFileRefSchema,
  botFileRowSchema,
  botHarnessOptionSchema,
  botHomeMessageSchema,
  botHomeSettingsSchema,
  botLoginSchema,
  botQuotaLineSchema,
  botRuleSchema,
  botServerEventSchema,
  botSnapshotSchema,
} from './wire/bot.js';

// DROIDEX Bot: one persistent agent that owns the user's outcomes as
// commitments and delegates the work to child chats. docs/internal/bot-architecture.md
// is the design; this file is its wire contract.

export const BOT_DEFAULT_NAME = 'Bot';
export const BOT_NAME_LIMIT = 40;
export const BOT_PERSONALITY_LIMIT = 2_000;
export const BOT_INSTRUCTIONS_LIMIT = 4_000;
export const BOT_MESSAGE_LIMIT = 20_000;

/**
 * A Bot session's tool role. Home talks to the user; a reader child reviews,
 * investigates or writes text without touching files; a writer child
 * implements in its own worktree.
 */
export const BOT_TOOL_ROLES = ['home', 'reader', 'writer'] as const;
export type BotToolRole = (typeof BOT_TOOL_ROLES)[number];

/**
 * The role a Bot session was launched with and a hash of its full tool
 * declarations, such as `home-3f9a1c2e`. A Codex thread keeps the tools it
 * declared at start, so a session whose hash no longer matches is replaced,
 * never resumed.
 */
export type BotToolSet = `${BotToolRole}-${string}`;

const BOT_TOOL_SET = /^(home|reader|writer)-[0-9a-f]{8}$/;

export function isBotToolSet(value: unknown): value is BotToolSet {
  return typeof value === 'string' && BOT_TOOL_SET.test(value);
}

/** What a child is asked to do. Only `implement` gets a writer. */
export const BOT_CHILD_KINDS = ['implement', 'review', 'investigate', 'write'] as const;
export type BotChildKind = (typeof BOT_CHILD_KINDS)[number];

/** How hard the task is, judged by Home; the router maps it to a reasoning effort. */
export const BOT_DEPTHS = ['deep', 'standard', 'light'] as const;
export type BotDepth = (typeof BOT_DEPTHS)[number];

export const BOT_COMMITMENT_STATUSES = [
  'waiting',
  'ready',
  'running',
  'needs-user',
  'paused',
  'verified',
  'failed',
  'cancelled',
] as const;
export type BotCommitmentStatus = (typeof BOT_COMMITMENT_STATUSES)[number];

/** Facts the sidecar reads from their owner. A child's report is a claim, never evidence. */
export const BOT_EVIDENCE_KINDS = ['ci', 'pr', 'review', 'artifact', 'answer'] as const;
export type BotEvidenceKind = (typeof BOT_EVIDENCE_KINDS)[number];

export const BOT_EVIDENCE_STATES = ['verified', 'stale', 'missing', 'not-verifiable'] as const;
export type BotEvidenceState = (typeof BOT_EVIDENCE_STATES)[number];

/** One receipt vocabulary for every effect: tools, the ledger and events. */
export const BOT_RECEIPT_STATES = [
  'queued',
  'delivered',
  'not-delivered',
  'cancelled',
  'refused',
  'failed',
  'unknown',
] as const;
export type BotReceiptState = (typeof BOT_RECEIPT_STATES)[number];

export const BOT_DECISION_STATES = [
  'open',
  'deferred',
  'settling',
  'approved',
  'denied',
  'stale',
  'expired',
] as const;
export type BotDecisionState = (typeof BOT_DECISION_STATES)[number];

/** What settling did. `callback-settled` means the request was answered, not that the action ran. */
export const BOT_DECISION_RESULTS = [
  'callback-settled',
  'callback-gone',
  'grant-issued',
  'grant-used',
  'grant-expired',
  'refused',
] as const;

export const BOT_BLOCKER_KINDS = [
  'decision',
  'quota',
  'failure',
  'ambiguous',
  'not-verifiable',
] as const;

export const BOT_CHILD_STATES = [
  'starting',
  'running',
  'waiting',
  'idle',
  'stopped',
  'failed',
] as const;

export const BOT_TIMELINE_KINDS = [
  'status',
  'message',
  'report',
  'question',
  'answer',
  'decision',
  'evidence',
  'pr',
] as const;

/** The Home settings that settle one by one after `bot.home.updateSettings`. */
export const BOT_HOME_SETTING_FIELDS = ['login', 'modelId', 'reasoningEffort'] as const;
export const BOT_SETTING_STATES = ['pending', 'applied', 'rejected'] as const;

/** Why a command changed nothing. `stale` carries the current revision, epoch or generation. */
export const BOT_RESULT_CODES = [
  'invalid',
  'stale',
  'not-found',
  'refused',
  'unavailable',
] as const;

/** A harness account. Droid's Main login has no profile; Alt and Alt 2 are separate accounts. */
export type BotLogin = z.infer<typeof botLoginSchema>;
export type BotHomeSettings = z.infer<typeof botHomeSettingsSchema>;
export type BotDelegation = z.infer<typeof botDelegationSchema>;
/** A user-written standing rule that allows one gate kind, optionally in one workspace. */
export type BotRule = z.infer<typeof botRuleSchema>;
export type BotQuotaLine = z.infer<typeof botQuotaLineSchema>;
export type BotHarnessOption = z.infer<typeof botHarnessOptionSchema>;
export type BotDecision = z.infer<typeof botDecisionSchema>;
export type BotDecisionChoice = z.infer<typeof botDecisionChoiceSchema>;
export type BotFileRef = z.infer<typeof botFileRefSchema>;
export type BotFileRow = z.infer<typeof botFileRowSchema>;
export type BotActivityRow = z.infer<typeof botActivityRowSchema>;
export type BotActivityDetail = z.infer<typeof botActivityDetailSchema>;
export type BotHomeMessage = z.infer<typeof botHomeMessageSchema>;
export type BotSnapshot = z.infer<typeof botSnapshotSchema>;
export type BotEvent = z.infer<typeof botEventSchema>;
export type BotCommand = z.infer<typeof botCommandSchema>;
export type BotServerEvent = z.infer<typeof botServerEventSchema>;
