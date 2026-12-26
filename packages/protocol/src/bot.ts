import type { z } from 'zod/v3';
import type { ArtifactKind } from './library.js';
import { isRecord } from './record.js';
import type { TranscriptEvent } from './transcript.js';
import type {
  botActivityDetailSchema,
  botActivityRowSchema,
  botCommandSchema,
  botDecisionChoiceSchema,
  botDecisionSettledSchema,
  botDecisionViewSchema,
  botDelegationSchema,
  botEventSchema,
  botFileRefSchema,
  botFileRowSchema,
  botHarnessOptionSchema,
  botHomeMessageSchema,
  botHomeSettingsSchema,
  botHomeSettingsRequestSchema,
  botLoginSchema,
  botMemorySchema,
  botQuotaLineSchema,
  botReminderSchema,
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
/** All Bot says in a turn that needs no message. It is not kept, so a live row that starts it is not shown. */
export const BOT_QUIET_REPLY = 'NO_MESSAGE';
/** One thing Bot remembers, and everything it remembers together: all of it is in each Home prompt. */
export const BOT_MEMORY_ITEM_LIMIT = 500;
export const BOT_MEMORY_LIMIT = 12_000;

/** How often a reminder comes back: at the same local time, or every so many minutes. */
export const BOT_REMINDER_REPEATS = ['daily', 'weekdays', 'weekly'] as const;
export const BOT_REMINDER_MIN_MINUTES = 5;
export type BotReminderRepeat = (typeof BOT_REMINDER_REPEATS)[number] | number;

const ONE_EMOJI =
  /^(?:\p{RI}{2}|\p{ExtPict}(?:\uFE0F|\p{EMod})?(?:\u200D\p{ExtPict}(?:\uFE0F|\p{EMod})?)*)$/u;

/** A reaction to a message is exactly one emoji. */
export function isBotReaction(value: string): boolean {
  return ONE_EMOJI.test(value);
}

/**
 * A Bot session's tool role. Home talks to the user; a reader child reviews,
 * investigates or writes text without touching files; a writer child
 * implements in its own worktree, or outside Git in the folder itself.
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

// Stable references: a title is never a target.
export const BOT_ID = /^[\w-]{1,128}$/;
export const BOT_COMMITMENT_ID = /^c_[\w-]{1,64}$/;
export const BOT_DECISION_ID = /^d_[\w-]{1,64}$/;
/** One recorded workspace output; the same path recorded twice gets two ids. */
export const BOT_OUTPUT_ID = /^o_[\w-]{1,64}$/;

/** The starter of a chat the Bot opened for one commitment. */
export interface BotStarter {
  by: 'bot';
  botId: string;
  commitmentId: string;
}

export function isBotStarter(value: unknown): value is BotStarter {
  if (!isRecord(value)) return false;
  const { by, botId, commitmentId } = value;
  return (
    by === 'bot' &&
    typeof botId === 'string' &&
    BOT_ID.test(botId) &&
    typeof commitmentId === 'string' &&
    BOT_COMMITMENT_ID.test(commitmentId)
  );
}

/**
 * Whether a session's Bot metadata is whole: a Home segment has purpose 'bot',
 * no starter and Home tools; a Bot child has a Bot starter and reader or
 * writer tools; every other session has no Bot tools. A Bot session missing
 * its tools could otherwise be resumed as a plain chat.
 */
export function botSessionMetadataValid(session: {
  sessionPurpose?: unknown;
  startedBy?: unknown;
  botTools?: unknown;
}): boolean {
  const { sessionPurpose, startedBy, botTools } = session;
  if (sessionPurpose === 'bot')
    return startedBy === undefined && isBotToolSet(botTools) && botTools.startsWith('home-');
  if (isRecord(startedBy) && startedBy.by === 'bot')
    return isBotStarter(startedBy) && isBotToolSet(botTools) && !botTools.startsWith('home-');
  return botTools === undefined;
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

/** Facts the sidecar reads from their owner, and for `artifact` Bot's own check too. A child's report is a claim, never evidence. */
export const BOT_EVIDENCE_KINDS = ['ci', 'pr', 'review', 'artifact', 'answer'] as const;
export type BotEvidenceKind = (typeof BOT_EVIDENCE_KINDS)[number];

export const BOT_EVIDENCE_STATES = ['verified', 'stale', 'missing'] as const;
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
  'merged',
  'not-merged',
  'merge-unconfirmed',
] as const;

/** One that was closed is `finished` when it had handed in its work, and `stopped` when it had not. */
export const BOT_CHILD_STATES = [
  'starting',
  'running',
  'waiting',
  'idle',
  'finished',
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

/** The settings of a child that settle one by one after `bot.chat.updateSettings`. */
export const BOT_CHILD_SETTING_FIELDS = ['modelId', 'reasoningEffort', 'autonomy'] as const;

/** What an output is. A file in a child's folder is a `file`. */
export const BOT_FILE_TYPES = [
  'doc',
  'table',
  'image',
  'design',
  'file',
  'change',
] as const satisfies readonly ArtifactKind[];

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
export type BotHomeSettingsRequest = z.infer<typeof botHomeSettingsRequestSchema>;
export type BotDelegation = z.infer<typeof botDelegationSchema>;
/** A user-written standing rule that allows one gate kind, optionally in one workspace. */
export type BotRule = z.infer<typeof botRuleSchema>;
export type BotQuotaLine = z.infer<typeof botQuotaLineSchema>;
export type BotHarnessOption = z.infer<typeof botHarnessOptionSchema>;
/** What the renderer sees of a decision. The Store keeps the durable record. */
export type BotDecisionView = z.infer<typeof botDecisionViewSchema>;
export type BotDecisionSettled = z.infer<typeof botDecisionSettledSchema>;
export type BotDecisionChoice = z.infer<typeof botDecisionChoiceSchema>;
export type BotFileRef = z.infer<typeof botFileRefSchema>;
export type BotFileRow = z.infer<typeof botFileRowSchema>;
export type BotActivityRow = z.infer<typeof botActivityRowSchema>;
export type BotActivityDetail = z.infer<typeof botActivityDetailSchema>;
export type BotHomeMessage = z.infer<typeof botHomeMessageSchema>;
export type BotMemory = z.infer<typeof botMemorySchema>;
export type BotReminder = z.infer<typeof botReminderSchema>;
export type BotSnapshot = z.infer<typeof botSnapshotSchema>;
export type BotEvent = z.infer<typeof botEventSchema>;
export type BotCommand = z.infer<typeof botCommandSchema>;
type WireEvent = z.infer<typeof botServerEventSchema>;
type RowsEvent = 'bot.chat.page' | 'bot.chat.live';
/** The wire checks only the parts of a transcript row it needs, so the rows are typed here. */
export type BotServerEvent =
  | Exclude<WireEvent, { type: RowsEvent }>
  | (Omit<Extract<WireEvent, { type: 'bot.chat.page' }>, 'rows'> & { rows: TranscriptEvent[] })
  | (Omit<Extract<WireEvent, { type: 'bot.chat.live' }>, 'row'> & { row?: TranscriptEvent });
/** A direct reply to one `bot.*` request; the others travel only on the ordered stream. */
export type BotReply = Exclude<BotServerEvent, { type: 'bot.batch' | 'bot.chat.live' }>;
