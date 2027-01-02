import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BOT_DEFAULT_NAME,
  BOT_COMMITMENT_ID,
  BOT_CHILD_KINDS,
  BOT_DEPTHS,
  BOT_FILE_TYPES,
  BOT_INSTRUCTIONS_LIMIT,
  BOT_RECEIPT_STATES,
  BOT_REMINDER_REPEATS,
  BOT_TIMELINE_KINDS,
  type ProviderKind,
} from '@droidex/protocol';
import {
  autonomySchema,
  botActivityRowSchema,
  botDecisionViewSchema,
  botFileRefSchema,
  botHomeMessageSchema,
  botHomeSettingsSchema,
  botLoginSchema,
  botSnapshotSchema,
} from '@droidex/protocol/wire';
import { z } from 'zod/v3';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import {
  artifactOriginSchema,
  evidenceTargetSchema,
  finishReceiptSchema,
} from './evidenceSchema.js';

const VERSION = 2;
/** How long Home waits after news, so that what comes together wakes it once. */
export const COALESCE_MS = 500;
const counter = z.number().int().nonnegative().safe();

const decisionSchema = botDecisionViewSchema
  .omit({ awaitsUser: true })
  .extend({
    policyRevision: counter,
    criteriaChange: z.literal(true).optional(),
    /** The child the user stopped, when this asks whether another may take its place. */
    replaces: z.string().min(1).optional(),
    /** The folder this asks the user to let Bot work in. */
    folder: z.string().min(1).optional(),
    bindingEpoch: counter.optional(),
    // Recovery uses the grant path when the native callback is gone, even after deferral.
    callbackGone: z.literal(true).optional(),
    /** Its chat went on without this step, which the user can still allow later. */
    putOff: z.literal(true).optional(),
    /** The user paused the work while this approval was still being applied, so it allows nothing. */
    voided: z.literal(true).optional(),
    /** Home decides this step of its child, which no gate holds, so the user is not asked. */
    forHome: z.literal(true).optional(),
    /** The exact shell command a native request asked to run, which an approval of it may grant once. */
    command: z.string().min(1).optional(),
    settlement: botDecisionViewSchema.shape.settlement
      .unwrap()
      .extend({ eventId: z.string().min(1) })
      .optional(),
  })
  .refine(
    ({ subject, commitmentId, bindingEpoch }) =>
      // Home's own chat has no binding, and what it asks there is for no commitment.
      subject.kind === 'app-use' || subject.kind === 'native-permission'
        ? (commitmentId === undefined) === (bindingEpoch === undefined)
        : commitmentId !== undefined && 'chat' in subject === (bindingEpoch !== undefined),
    'Only child decisions bind to an epoch, and only what Home itself asks to do needs no commitment',
  )
  .refine(
    ({ state, settlement, result }) =>
      state !== 'settling' ||
      (result === undefined &&
        ['approve', 'always', 'deny'].some((kind) => kind === settlement?.choice.kind)),
    'Settling requires an unresolved approval or denial',
  );

export type BotDecision = z.infer<typeof decisionSchema>;

const commitmentSchema = botActivityRowSchema
  .omit({ actions: true, working: true })
  .extend({
    goal: z.string(),
    scope: z.string(),
    createdAt: counter,
    criteriaFrozenAt: counter.optional(),
    criteria: z.array(
      botActivityRowSchema.shape.criteria.element.extend({
        target: evidenceTargetSchema.optional(),
      }),
    ),
    finish: finishReceiptSchema.optional(),
    /** The user message `sourceMessageId` names, kept because Home's own queue moves on. */
    source: z.object({ text: z.string(), at: counter }).strict().optional(),
    /** Since when it waits, on a child's delivery, on the user's decisions, on pull requests as they were read, on chats of the user's, or on Home alone, and how often Home was told. */
    standstill: z
      .object({
        since: counter,
        delivery: z.string().optional(),
        decisions: z.string().optional(),
        checks: z.string().optional(),
        chats: z.string().optional(),
        // Saved as `true` while Home was told only once.
        told: z.union([counter, z.literal(true).transform(() => 1)]).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type BotCommitment = z.infer<typeof commitmentSchema>;

/** Whether Bot still owes the user this outcome. */
export function isOpenCommitment({ status }: Pick<BotCommitment, 'status'>): boolean {
  return status !== 'verified' && status !== 'failed' && status !== 'cancelled';
}

/** Whether the user has paused Bot or this commitment. */
export function isPaused(
  bot: Pick<BotRecord, 'paused' | 'commitments'>,
  commitmentId: string | undefined,
): boolean {
  return (
    bot.paused ||
    bot.commitments.some((item) => item.commitmentId === commitmentId && item.status === 'paused')
  );
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const json: z.ZodType<Json> = z.lazy(() =>
  z.union([z.null(), z.boolean(), z.number().finite(), z.string(), z.array(json), z.record(json)]),
);

const childLaunchSchema = z
  .object({
    appSessionId: z.string().uuid(),
    commitmentId: z.string().regex(BOT_COMMITMENT_ID),
    /** It was stopped before its first brief reached it, so it did nothing. */
    unstarted: z.literal(true).optional(),
    /** The agent this one helps, which briefs it, answers it and hears its news. It ends with that agent. */
    owner: z.string().uuid().optional(),
    kind: z.enum(BOT_CHILD_KINDS),
    depth: z.enum(BOT_DEPTHS),
    route: z.union([z.literal('auto'), botHomeSettingsSchema]),
    brief: z.string(),
    doneWhen: z.string(),
    /** What the chat last reported it runs on. */
    settings: botHomeSettingsSchema,
    autonomy: autonomySchema,
    /** The level the user set on this child themselves, which Bot never raises. */
    autonomyLimit: autonomySchema.optional(),
    /** Moves when Bot asks for a change and when the chat's settings change without it. */
    settingsRevision: counter,
    /** What Bot asked for and the chat does not run on yet. */
    pending: z
      .object({ settings: botHomeSettingsSchema, autonomy: autonomySchema })
      .strict()
      .optional(),
    /** The pool its launch was admitted on. */
    pool: z.enum(['standard', 'core']).optional(),
    manifest: z.string(),
    workspaceGrant: z.string(),
    policyRevision: counter,
    epoch: counter,
    workspace: z.union([
      z
        .object({
          root: z.string(),
          cwd: z.string(),
          branch: z.string(),
          baseCommit: z.string(),
        })
        .strict(),
      /** Outside Git, the child works in the granted folder itself. */
      z.object({ root: z.string(), cwd: z.string() }).strict(),
    ]),
    /** The branch or pull request Home named, and what the child started from. */
    from: z.string().optional(),
    base: z.object({ name: z.string(), since: z.string().optional() }).strict(),
    /** The branch of origin a writer adds to, when Home had it continue one. */
    continues: z.string().optional(),
    /** Written by versions that lined children up, and dropped on load. Goes with `lineup`. */
    after: z.array(z.string().uuid()).optional(),
    title: z.string(),
    prompt: z.string(),
    /** The user stopped this child, so no other takes its role until they allow a replacement. */
    stoppedByUser: z.literal(true).optional(),
  })
  .strict()
  .refine((child) => (child.settings.login.provider === 'droid') === (child.pool !== undefined), {
    path: ['pool'],
    message: 'A quota pool is required for Droid children only.',
  });

export type BotChildLaunch = z.infer<typeof childLaunchSchema>;

const intentSchema = z
  .object({
    actionId: z.string().min(1),
    fingerprint: z.string().min(1),
    state: z.enum(BOT_RECEIPT_STATES),
    destination: json.optional(),
    result: json.optional(),
    child: childLaunchSchema.optional(),
    artifactOrigin: artifactOriginSchema.optional(),
  })
  .strict();

export type BotIntent = z.infer<typeof intentSchema>;

/** Whether a commitment in this state takes another child. One that waits for the user still has other work. */
export function takesChildren(status: BotCommitment['status'] | undefined): boolean {
  return status === 'ready' || status === 'running' || status === 'needs-user';
}

export function isActiveChildIntent(intent: BotIntent): boolean {
  return (
    intent.child !== undefined &&
    (intent.state === 'queued' || intent.state === 'delivered' || intent.state === 'unknown')
  );
}

/** Whether its child ever got to work. Stopping one clears its delivery state, not its authorship. */
export function hasWorked({ child, state }: BotIntent): boolean {
  return (
    child !== undefined &&
    (state === 'delivered' ||
      state === 'unknown' ||
      (state === 'cancelled' && child.epoch > 0 && !child.unstarted))
  );
}

/** The PR DROIDEX watches for a chat. */
export function watchedPr(
  { watches }: Readonly<Pick<BotRecord, 'watches'>>,
  chat: string,
): string | undefined {
  return watches.find(
    (item): item is BotPrWatch =>
      item.kind === 'pr' && item.state === 'active' && item.chat === chat,
  )?.pr;
}

/** The binding a Bot child acts under while it may still act. */
export function activeChild(
  bot: Pick<BotRecord, 'intents'>,
  chat: string,
): BotChildLaunch | undefined {
  const intent = bot.intents.find(({ child }) => child?.appSessionId === chat);
  return intent && isActiveChildIntent(intent) ? intent.child : undefined;
}

/** The agent `chat` helps, while that one may still act. */
export function ownerOf(bot: Pick<BotRecord, 'intents'>, chat: string): BotChildLaunch | undefined {
  const owner = bot.intents.find(({ child }) => child?.appSessionId === chat)?.child?.owner;
  return owner === undefined ? undefined : activeChild(bot, owner);
}

/** The agents that help `chat` and that nobody stopped. */
export function helpersOf(bot: Readonly<BotRecord>, chat: string) {
  return bot.intents.filter(
    (intent): intent is BotIntent & { child: BotChildLaunch } =>
      intent.child?.owner === chat && isActiveChildIntent(intent),
  );
}

/** The harness a Home segment or a child was opened on, known even when its session or binding is gone. */
export function chatProvider(
  { segments, intents }: Pick<BotRecord, 'segments' | 'intents'>,
  chat: string,
): ProviderKind | undefined {
  const segment = segments.find(({ appSessionId }) => appSessionId === chat);
  const child = intents.find((intent) => intent.child?.appSessionId === chat)?.child;
  return (segment?.login ?? child?.settings.login)?.provider;
}

/**
 * One approved step a child or Home may take once: this exact command, in its own
 * folder, while its binding epoch, which Home has none of, and the policy revision still match.
 * A Stop bumps the epoch and expires it with every other grant of that chat.
 */
const grantSchema = z
  .object({
    decisionId: z.string().min(1),
    chat: z.string().min(1),
    epoch: counter.optional(),
    policyRevision: counter,
    command: z.string().min(1),
    expiresAt: counter,
    state: z.enum(['issued', 'used', 'expired']),
  })
  .strict();

export type BotGrant = z.infer<typeof grantSchema>;

/** A fix handed to the writer, kept until its turn ends so a restart can tell what it cut short. */
const prFixSchema = z
  .object({
    deliveryId: z.string().min(1),
    head: z.string().min(1),
    /** The news it carries, as `prNews` keys it, and in a line. */
    keys: z.array(z.string()),
    summary: z.string(),
    /** The failing checks in it. */
    checks: z.array(z.string()),
  })
  .strict();

const PR_NOTICES = [
  'green',
  'ready',
  'plateau',
  'held',
  'fix-failed',
  'unconfirmed',
  'unreadable',
] as const;

const prWatchSchema = z
  .object({
    watchId: z.string().min(1),
    kind: z.literal('pr'),
    commitmentId: z.string().regex(BOT_COMMITMENT_ID),
    pr: z.string().min(1),
    prNumber: z.number().int().positive(),
    repo: z.string().min(1),
    chat: z.string().min(1),
    bindingEpoch: counter,
    branch: z.string().min(1),
    until: counter,
    reason: z.string().min(1),
    state: z.enum(['active', 'cancelled', 'ended']),
    endedReason: z
      .enum([
        'merged',
        'closed',
        'expired',
        'binding-invalid',
        'commitment-settled',
        'child-stopped',
      ])
      .optional(),
    createdAt: counter,
    lastHead: z.string().optional(),
    lastCheckStatus: z.enum(['passed', 'failed', 'pending', 'empty', 'unknown']).optional(),
    lastChecksDone: counter.optional(),
    /** Its checks still run, or something on it is on its way to the writer. */
    moves: z.boolean().optional(),
    /** The news the writer already had, for as long as it is still true. */
    handled: z.array(z.string()),
    /** The head at which the writer was last asked to fix each check. */
    attempted: z.record(z.string()),
    /** What Home already heard about `lastHead`. */
    told: z.array(z.enum(PR_NOTICES)),
    fix: prFixSchema.optional(),
  })
  .strict();

const timeWatchSchema = z
  .object({
    watchId: z.string().min(1),
    kind: z.literal('time'),
    /** Absent for a reminder to the user, which serves no commitment. */
    commitmentId: z.string().regex(BOT_COMMITMENT_ID).optional(),
    at: counter,
    /** It comes back at this minute of the local day, or so many minutes after it was last due. */
    repeat: z
      .union([
        z.object({ every: z.enum(BOT_REMINDER_REPEATS), minute: counter }).strict(),
        z.object({ everyMinutes: counter.positive() }).strict(),
      ])
      .optional(),
    /** It does not come back after this. */
    until: counter.optional(),
    /** What the user sees it by. */
    title: z.string().min(1).optional(),
    reason: z.string().min(1),
    /** `due` until Home has it. One that was heard or cancelled, or lost its commitment, leaves the record. */
    state: z.enum(['active', 'due']),
    createdAt: counter,
  })
  .strict();

const watchSchema = z.discriminatedUnion('kind', [prWatchSchema, timeWatchSchema]);

/**
 * A chat or Project of the user's that Bot follows, once for each commitment
 * that needs it and once for none. A Project stays, and so does a chat it
 * follows for a commitment or handles; any other goes once it stops.
 */
const chatWatchSchema = z
  .object({
    watchId: z.string().min(1),
    /** Its appSessionId, or the Project's id. */
    chat: z.string().min(1),
    reason: z.string().min(1),
    /** When Bot last asked. */
    since: counter,
    /** What Bot follows it for, and ends with it. */
    commitmentId: z.string().regex(BOT_COMMITMENT_ID).optional(),
    /** The user handed the chat to Bot for this, or for good, and Bot allows its ordinary steps for them. */
    handled: z.literal(true).optional(),
    /** When Home last heard how it stopped, unless Bot asked again since. */
    heard: counter.optional(),
  })
  .strict();

export type BotPrFix = z.infer<typeof prFixSchema>;
export type BotPrNotice = (typeof PR_NOTICES)[number];
export type BotPrWatch = z.infer<typeof prWatchSchema>;
export type BotWatch = z.infer<typeof watchSchema>;
export type BotChatWatch = z.infer<typeof chatWatchSchema>;

/** A watch on a chat the user hands to Bot, or with a `reason` of Bot's own. */
export function newChatWatch(chat: string, reason = 'The user handed it to you.'): BotChatWatch {
  return { watchId: `w_${randomUUID().slice(0, 12)}`, chat, reason, since: Date.now() };
}

/** One Home conversation. Only the active segment ever opens; the others are history. */
const segmentSchema = z
  .object({
    appSessionId: z.string().min(1),
    login: botLoginSchema,
    botTools: z.string().min(1),
    startedAt: counter,
  })
  .strict();

export type BotHomeSegment = z.infer<typeof segmentSchema>;

/** A background update for Home. A later item with the same key replaces an unclaimed one. */
const inboxItemSchema = z
  .object({
    id: z.string().min(1),
    source: z.enum(['child', 'timer', 'pr', 'decision', 'home', 'chat']),
    text: z.string().min(1),
    at: counter,
    commitmentId: z.string().regex(BOT_COMMITMENT_ID).optional(),
    key: z.string().min(1).optional(),
    /** The agent whose helper it is about, which hears it instead of Home. Always one at work. */
    to: z.string().uuid().optional(),
    /** Goes along with Home's next turn, and starts none. */
    quiet: z.literal(true).optional(),
  })
  .strict();

export type BotInboxItem = z.infer<typeof inboxItemSchema>;

/**
 * The Home turn being handed over, written before the runtime sees it. Its
 * messages and items stay queued until the receipt settles, so a crash
 * reconciles them by `deliveryId` instead of losing or repeating them.
 */
const homeDeliverySchema = z
  .object({
    deliveryId: z.string().min(1),
    segment: z.string().min(1),
    messageIds: z.array(z.string()),
    itemIds: z.array(z.string()),
    /** Goes into the turn under way, not a turn of its own. */
    steered: z.literal(true).optional(),
  })
  .strict();

export type BotHomeDelivery = z.infer<typeof homeDeliverySchema>;

/** The suggested task a message of the user's hands over. They do not see its brief beside their words. */
const handedTaskSchema = z
  .object({
    messageId: z.string().min(1),
    workspace: z.string().min(1),
    key: z.string().min(1),
    brief: z.string().min(1),
  })
  .strict();

export type BotHandedTask = z.infer<typeof handedTaskSchema>;

/** What happened on a commitment and no other part of the record keeps. views.ts adds the rest. */
const timelineEventSchema = z
  .object({
    commitmentId: z.string().regex(BOT_COMMITMENT_ID),
    at: counter,
    kind: z.enum(BOT_TIMELINE_KINDS),
    text: z.string(),
    chat: z.string().min(1).optional(),
  })
  .strict();

export type BotTimelineEvent = z.infer<typeof timelineEventSchema>;

/** One output as its child handed it over. A workspace file may change later; its hash tells. */
const outputSchema = z
  .object({
    ref: botFileRefSchema,
    type: z.enum(BOT_FILE_TYPES),
    commitmentId: z.string().regex(BOT_COMMITMENT_ID),
    chat: z.string().min(1).optional(),
    title: z.string(),
    createdAt: counter,
    sha256: z.string().optional(),
  })
  .strict();

export type BotOutput = z.infer<typeof outputSchema>;

const holdSchema = z.object({ until: counter, reason: z.string().min(1).optional() }).strict();

const declinedTeammateSchema = z
  .object({
    /** The kind of work the user turned down, in plain words. */
    kind: z.string().min(1).max(200),
    at: counter,
  })
  .strict();

const teammateLookSchema = z
  .object({
    /** When Bot was last sent a look at the user's recent chats. */
    lastLookAt: counter.optional(),
    /** Kinds of work the user turned down, kept for 30 days so Bot does not offer them again. */
    declined: z.array(declinedTeammateSchema).default([]),
  })
  .strict();

const proposalReadingSchema = z
  .object({
    id: z.string().min(1),
    messageId: z.string().min(1),
  })
  .strict();

const recordSchema = botSnapshotSchema
  .omit({
    activity: true,
    decisions: true,
    quota: true,
    customize: true,
    reminders: true,
  })
  .extend({
    seq: counter,
    policyRevision: counter,
    home: botSnapshotSchema.shape.home.omit({ waiting: true }),
    commitments: z.array(commitmentSchema),
    decisions: z.array(decisionSchema),
    intents: z.array(intentSchema),
    /** What an older version lined up and never started, for retireChildren to tell. Remove it one release after this one. */
    lineup: z
      .array(z.object({ input: z.object({ commitmentId: z.string(), title: z.string() }) }))
      .optional(),
    /** `userRevision` counts the user's own edits, which a running Home has not seen. */
    memory: botSnapshotSchema.shape.memory.extend({ userRevision: counter }),
    grants: z.array(grantSchema),
    /** Folders the user took from Bot, which it gets back only when they say so. */
    removedWorkspaces: z.array(z.string()).default([]),
    watches: z.array(watchSchema),
    chatWatches: z.array(chatWatchSchema).default([]),
    /** Bot hears only of the chats it watches. Absent, it hears of every chat of the user's that stops or asks. */
    watchedChatsOnly: z.literal(true).optional(),
    timeline: z.array(timelineEventSchema),
    outputs: z.array(outputSchema),
    /** When turns were admitted on each login, for as long as a reading may miss them. */
    admission: z.object({ admittedAt: z.record(z.array(counter)) }).strict(),
    segments: z.array(segmentSchema),
    /** Where the active segment works, named after Bot. Absent until Bot first starts. */
    homeFolder: z.string().min(1).optional(),
    /** A replacement segment, until its first delivered turn has given it the checkpoint. */
    handoffTo: z.string().min(1).optional(),
    /** The Home conversation as the user reads it. homeConversation.ts keeps it. */
    conversation: z.array(botHomeMessageSchema),
    /** Each as long as the conversation has its message. */
    handedTasks: z.array(handedTaskSchema).default([]),
    inbox: z.array(inboxItemSchema),
    delivery: homeDeliverySchema.optional(),
    /** Background items Home may or may not have heard. They are never sent again. */
    unconfirmedItems: z.array(inboxItemSchema),
    /** Until when Home is not given anything, or no background items. homeHolds.ts keeps them. */
    holds: z.object({ all: holdSchema.optional(), updates: holdSchema.optional() }).strict(),
    /** The user message Home heard last, which a commitment saved in its turn answers. */
    lastUserMessageId: z.string().min(1).optional(),
    /** When Bot last looked at recent chats for a teammate to offer, and what was turned down. */
    teammateLook: teammateLookSchema.optional(),
    /** The active Set-it-up reading on a proposal card, if one is running. */
    proposalReading: proposalReadingSchema.optional(),
  })
  .strict();

const documentSchema = z.object({ version: z.literal(VERSION), bot: recordSchema }).strict();
const versionSchema = z.object({ version: counter });

export type BotRecord = z.infer<typeof recordSchema>;

export function botName({ profile }: Pick<BotRecord, 'profile'>): string {
  return profile.name ?? BOT_DEFAULT_NAME;
}

/** Whether a settings change is still being applied. Home takes no turn until it settles. */
export function homeChanging({ request }: Pick<BotRecord['home'], 'request'>): boolean {
  return Object.values(request?.fields ?? {}).some(({ state }) => state === 'pending');
}

export function newBotRecord(): BotRecord {
  return {
    botId: randomUUID(),
    seq: 0,
    paused: false,
    profile: { revision: 0 },
    instructions: { revision: 0, text: '', limit: BOT_INSTRUCTIONS_LIMIT },
    memory: { items: [], revision: 0, userRevision: 0 },
    home: { generation: 0, settingsRevision: 0, busy: false, queued: [] },
    delegation: {
      revision: 0,
      logins: [],
      pins: [],
      depthModels: [],
      workspaces: [],
      anyFolder: true,
      unmetered: false,
      extraUsage: false,
      quotaShare: 90,
    },
    rules: { revision: 0, items: [] },
    policyRevision: 0,
    commitments: [],
    decisions: [],
    intents: [],
    grants: [],
    removedWorkspaces: [],
    chatWatches: [],
    watches: [],
    timeline: [],
    outputs: [],
    admission: { admittedAt: {} },
    segments: [],
    conversation: [],
    handedTasks: [],
    inbox: [],
    unconfirmedItems: [],
    holds: {},
  };
}

/** The committed file is the only recovery source. Interrupted temporary writes are ignored. */
export class BotStore {
  readonly path: string;

  constructor(historyDirectory: string) {
    this.path = join(historyDirectory, 'bot', 'bot.json');
  }

  async load(): Promise<BotRecord | undefined> {
    let content: string;
    try {
      content = await readFile(this.path, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      const data: unknown = JSON.parse(content);
      const { version } = versionSchema.parse(data);
      if (version !== VERSION) throw new Error(`Unsupported Bot store version ${String(version)}`);
      const { bot } = documentSchema.parse(data);
      // Saved before that was the default, by a user who never said.
      bot.delegation.anyFolder ??= true;
      for (const { child } of bot.intents) delete child?.after;
      return bot;
    } catch (cause) {
      throw new Error(
        `This version of DROIDEX cannot read what the Bot saved in ${this.path}. If a newer version wrote it, update DROIDEX. The file is left as it is.`,
        { cause },
      );
    }
  }

  async save(bot: BotRecord): Promise<BotRecord> {
    const document = documentSchema.parse({ version: VERSION, bot });
    await writeFileAtomically(this.path, JSON.stringify(document));
    return document.bot;
  }
}
