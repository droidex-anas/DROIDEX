import { z } from 'zod/v3';
import {
  BOT_COMMITMENT_ID,
  BOT_DECISION_ID,
  BOT_ID,
  BOT_OUTPUT_ID,
  BOT_CHILD_KINDS,
  BOT_CHILD_SETTING_FIELDS,
  BOT_CHILD_STATES,
  BOT_COMMITMENT_STATUSES,
  BOT_DECISION_RESULTS,
  BOT_DECISION_STATES,
  BOT_DEPTHS,
  BOT_EVIDENCE_KINDS,
  BOT_EVIDENCE_STATES,
  BOT_FILE_TYPES,
  BOT_HOME_SETTING_FIELDS,
  BOT_INSTRUCTIONS_LIMIT,
  BOT_MEMORY_ITEM_LIMIT,
  BOT_MESSAGE_LIMIT,
  BOT_NAME_LIMIT,
  BOT_PERSONALITY_LIMIT,
  BOT_PROPOSAL_CHATS,
  BOT_RECEIPT_STATES,
  BOT_REMINDER_REPEATS,
  BOT_RESULT_CODES,
  BOT_TIMELINE_KINDS,
  BOT_TOOL_ROLES,
  isBotReaction,
} from '../bot.js';
import { GATE_KINDS } from '../projects.js';
import { githubPrUrl } from '../pullRequests.js';
import {
  appSessionIdSchema,
  autonomySchema,
  boundedInt,
  computerAccessSchema,
  computerUseAppSchema,
  finiteNum,
  nonEmptyStr,
  nonNegInt,
  posInt,
  reasoningEffortSchema,
  wireId,
} from './primitives.js';
import {
  droidProfileSchema,
  providerKindSchema,
  usageLimitSchema,
  usageMeterSchema,
} from './providers.js';
import { tailoredHabitsSchema, tailoredQuestionsSchema } from './tailored.js';
import { sessionTeammateSchema, teammateSchema } from './teammates.js';
import { transcriptEventSchema } from './transcript.js';

export const botIdSchema = z.string().regex(BOT_ID);
export const commitmentIdSchema = z.string().regex(BOT_COMMITMENT_ID);
export const decisionIdSchema = z.string().regex(BOT_DECISION_ID);

const chat = appSessionIdSchema;
const revision = nonNegInt;
const at = nonNegInt;
const absolutePath = z
  .string()
  .max(4_096)
  .regex(/^(?:\/|[A-Za-z]:[\\/])/);
// Non-blank, and kept exactly as written: indentation in a message can matter.
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => /\S/.test(value));

export const botLoginSchema = z
  .object({ provider: providerKindSchema, droidProfile: droidProfileSchema.optional() })
  .strict()
  .refine((login) => login.droidProfile === undefined || login.provider === 'droid');

export const botHomeSettingsSchema = z.object({
  login: botLoginSchema,
  modelId: wireId,
  reasoningEffort: reasoningEffortSchema.optional(),
});

const settingFieldSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('pending') }).strict(),
  z.object({ state: z.literal('applied') }).strict(),
  z.object({ state: z.literal('rejected'), reason: nonEmptyStr }).strict(),
]);

const homeSettingFieldsSchema = z.record(z.enum(BOT_HOME_SETTING_FIELDS), settingFieldSchema);

/**
 * A model change resets the effort to the new model's default unless the same
 * request sets one; a null effort resets it alone. A login change replaces
 * Home through a checkpoint.
 */
const botHomeChangesSchema = z
  .object({
    login: botLoginSchema.optional(),
    modelId: wireId.optional(),
    reasoningEffort: reasoningEffortSchema.nullable().optional(),
  })
  .strict()
  .refine((changes) => Object.keys(changes).length > 0);

/**
 * The latest settings request and how each changed field ended. It stays
 * after every field settles, until the next request, so a client that
 * reconnects still reads its own outcome.
 */
export const botHomeSettingsRequestSchema = z
  .object({ requestId: wireId, changes: botHomeChangesSchema, fields: homeSettingFieldsSchema })
  .strict()
  .refine(({ changes, fields }) => Object.keys(changes).every((field) => field in fields));

const botHomeSchema = z.object({
  generation: nonNegInt,
  activeAppSessionId: chat.optional(),
  /** Absent until a harness Bot can run on is signed in; `customize` says why each cannot. */
  settings: botHomeSettingsSchema.optional(),
  settingsRevision: revision,
  request: botHomeSettingsRequestSchema.optional(),
  switching: z.object({ target: botHomeSettingsSchema, interrupt: z.boolean() }).optional(),
  busy: z.boolean(),
  /** The user's messages the turn under way is for, until Bot's first words in it. */
  answering: z.array(wireId).optional(),
  /** The user's messages no turn has been given yet, which they can still take back. */
  queued: z.array(z.object({ messageId: wireId, text: z.string(), at })),
  /** The ids of the teammates at work on a message from this chat. */
  teammates: z.array(nonEmptyStr).optional(),
  /** Why Home takes nothing now, or only the user's messages, and when it tries again. */
  waiting: z
    .object({ what: z.enum(['all', 'updates']), reason: nonEmptyStr, until: at })
    .optional(),
});

const botProfileSchema = z.object({
  name: text(BOT_NAME_LIMIT).optional(),
  personality: text(BOT_PERSONALITY_LIMIT).optional(),
  appearance: text(200).optional(),
  revision,
});

const botInstructionsSchema = z.object({
  text: z.string().max(BOT_INSTRUCTIONS_LIMIT),
  limit: z.literal(BOT_INSTRUCTIONS_LIMIT),
  revision,
});

/** What Bot wrote down to keep across conversations. The user can read, change and delete all of it. */
export const botMemorySchema = z.object({
  items: z.array(z.object({ id: wireId, text: text(BOT_MEMORY_ITEM_LIMIT), at }).strict()),
  revision,
});

/** A time Bot set to come back at: for the user, or to go on with a commitment. */
export const botReminderSchema = z.object({
  id: wireId,
  /** In the past for one that came due and Bot has not taken up yet. */
  at,
  /** A number is the minutes between two times. */
  repeat: z.union([z.enum(BOT_REMINDER_REPEATS), z.number().int().positive()]).optional(),
  /** When a repeating one stops by itself. */
  until: at.optional(),
  /** What the user sees it by. Absent when Bot gave none. */
  title: z.string().optional(),
  /** What Bot told itself to do when it is due, in full. */
  text: z.string(),
  commitmentId: commitmentIdSchema.optional(),
});

const childKindSchema = z.enum(BOT_CHILD_KINDS);

const botDelegationInputSchema = z
  .object({
    logins: z.array(z.object({ login: botLoginSchema, enabled: z.boolean() }).strict()),
    /** The user's choice per kind of work; it wins over routing. */
    pins: z.array(
      z
        .object({
          kind: childKindSchema,
          login: botLoginSchema.optional(),
          modelId: wireId.optional(),
          reasoningEffort: reasoningEffortSchema.optional(),
        })
        .strict(),
    ),
    depthModels: z.array(
      z.object({ login: botLoginSchema, depth: z.enum(BOT_DEPTHS), modelId: wireId }).strict(),
    ),
    workspaces: z.array(absolutePath),
    /** Bot need not ask before it works in another folder. An update without it leaves it as it is. */
    anyFolder: z.boolean().optional(),
    /** Harnesses with no usage meters may run unattended work. */
    unmetered: z.boolean(),
    /** Paid extra usage past a plan's limit may be spent. */
    extraUsage: z.boolean(),
    /** New work stops once any applicable quota window passes this percentage. */
    quotaShare: boundedInt(1, 100),
  })
  .strict();

export const botDelegationSchema = botDelegationInputSchema.extend({ revision });

const gateKindSchema = z.enum(GATE_KINDS);

const botRuleInputSchema = z
  .object({
    id: wireId.optional(),
    gate: gateKindSchema,
    workspace: absolutePath.optional(),
    text: text(2_000),
  })
  .strict();

export const botRuleSchema = botRuleInputSchema.extend({ id: wireId });

/** One limit of a plan. Which ones there are depends on the plan. */
const botQuotaWindowSchema = usageMeterSchema.pick({
  window: true,
  durationMs: true,
  model: true,
  usedPercent: true,
  resetsAt: true,
});

export const botQuotaLineSchema = z.object({
  login: botLoginSchema,
  /** The Droid model pool the line applies to; absent for every other harness. */
  pool: z.enum(['standard', 'core']).optional(),
  state: z.enum(['below', 'at-line', 'stale', 'unmetered']),
  usedPercent: finiteNum.min(0).max(100).optional(),
  resetsAt: at.optional(),
  observedAt: at.optional(),
  /** Every limit that counts now; `usedPercent` is the fullest of them. */
  windows: z.array(botQuotaWindowSchema).optional(),
});

export const botHarnessOptionSchema = z.object({
  provider: providerKindSchema,
  logins: z.array(
    z.object({
      login: botLoginSchema,
      label: nonEmptyStr,
      connected: z.boolean(),
      /** Why Bot cannot run on it now. */
      reason: nonEmptyStr.optional(),
    }),
  ),
  /** Whether each role can run on this harness, and why not. */
  roles: z.array(
    z.object({
      role: z.enum(BOT_TOOL_ROLES),
      available: z.boolean(),
      scope: z.string(),
      reason: z.string().optional(),
    }),
  ),
  models: z.array(
    z.object({
      id: wireId,
      displayName: nonEmptyStr,
      efforts: z.array(reasoningEffortSchema),
      defaultEffort: reasoningEffortSchema.optional(),
    }),
  ),
});

const decisionSubjectSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('native-permission'),
    chat,
    requestId: wireId,
    runtime: nonNegInt,
    /** The command, or what it would change. A decision without `gate` is one DROIDEX cannot sort. */
    target: z.string(),
    /** Why, in the child's words. */
    reason: z.string().optional(),
  }),
  z.object({
    kind: z.literal('gate-request'),
    chat,
    toolCallId: wireId,
    action: z.string(),
    command: z.string().optional(),
    /** Why, in the child's words. */
    reason: z.string(),
  }),
  /** DROIDEX merges it itself once the user approves, and only while it is at `head`. */
  z.object({
    kind: z.literal('merge'),
    pr: z.string().url(),
    number: posInt,
    title: z.string(),
    base: z.string(),
    head: z.string(),
  }),
  z.object({
    kind: z.literal('user-choice'),
    question: z.string(),
    options: z.array(z.string()),
    recommendation: z.string().optional(),
  }),
  /** Using an app on the Mac, above what the user allows there. Only the user answers it, never Bot. */
  z.object({
    kind: z.literal('app-use'),
    /** Home's own chat, or a child's. */
    chat,
    requestId: wireId,
    runtime: nonNegInt,
    /** The app, and the level it would have to allow for this. */
    app: computerUseAppSchema,
    /** The step, and below it in full whatever it types. With `access`, what agents could do from now on. */
    does: z.string(),
    /** Set when it asks for the level itself, which a yes gives in every chat, and not for one step. */
    access: computerAccessSchema.optional(),
  }),
]);

export const botDecisionChoiceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('approve') }).strict(),
  /** For `app-use` alone: the app allows that level from now on, in every chat. */
  z.object({ kind: z.literal('always') }).strict(),
  z.object({ kind: z.literal('deny') }).strict(),
  z.object({ kind: z.literal('later') }).strict(),
  z.object({ kind: z.literal('option'), option: text(2_000) }).strict(),
  z.object({ kind: z.literal('answer'), text: text(BOT_MESSAGE_LIMIT) }).strict(),
]);

/**
 * The public view of a decision. Strict, so the Store's durable record, which
 * also holds the binding epoch, policy revision and settling event, can never
 * pass for a view with those fields silently dropped.
 */
export const botDecisionViewSchema = z
  .object({
    id: decisionIdSchema,
    revision,
    /** What it is for. None on Home's own `app-use` and `native-permission`. */
    commitmentId: commitmentIdSchema.optional(),
    subject: decisionSubjectSchema,
    gate: gateKindSchema.optional(),
    state: z.enum(BOT_DECISION_STATES),
    /** Whether the user can still settle it, which `state` alone does not say. */
    awaitsUser: z.boolean(),
    settlement: z
      .object({ by: z.enum(['user', 'rule']), choice: botDecisionChoiceSchema, at })
      .strict()
      .optional(),
    result: z.enum(BOT_DECISION_RESULTS).optional(),
    createdAt: at,
  })
  .strict();

/** A workspace output is the path as recorded on one commitment, which may since have changed. */
export const botFileRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('library'), artifactId: wireId, version: posInt }).strict(),
  z
    .object({
      kind: z.literal('workspace'),
      outputId: z.string().regex(BOT_OUTPUT_ID),
      path: absolutePath,
    })
    .strict(),
]);

export const botFileRowSchema = z.object({
  ref: botFileRefSchema,
  type: z.enum(BOT_FILE_TYPES),
  title: z.string(),
  commitmentId: commitmentIdSchema,
  chat: chat.optional(),
  createdAt: at,
  availability: z.enum(['available', 'missing', 'revoked']),
});

const botCriterionSchema = z.object({
  id: wireId,
  text: z.string(),
  evidence: z.enum(BOT_EVIDENCE_KINDS),
  state: z.enum(BOT_EVIDENCE_STATES),
  /**
   * The fact the sidecar read and what it is bound to: a head SHA, `artifactId@version` or a decision
   * id. `own-check` is what Bot saw when it checked the result itself, in its words.
   */
  fact: z
    .object({ evidenceId: wireId, boundTo: z.string(), summary: z.string(), readAt: at })
    .optional(),
  addedAfterDispatch: z.literal(true).optional(),
});

/** An action valid at the row's revision, with its exact target. */
const botActionSchema = z.discriminatedUnion('command', [
  z.object({
    command: z.enum([
      'bot.commitment.cancel',
      'bot.commitment.pause',
      'bot.commitment.resume',
      'bot.commitment.steer',
    ]),
    commitmentId: commitmentIdSchema,
    revision,
  }),
  z.object({ command: z.literal('bot.chat.stop'), chat, epoch: nonNegInt }),
  z.object({ command: z.literal('bot.decision.settle'), decisionId: decisionIdSchema, revision }),
]);

export const botActivityRowSchema = z.object({
  commitmentId: commitmentIdSchema,
  revision,
  title: z.string(),
  sourceMessageId: wireId,
  status: z.enum(BOT_COMMITMENT_STATUSES),
  /** An agent works on it now, while `running` only says that its work has begun. */
  working: z.boolean().optional(),
  /** Written by the sidecar from events, never by the model. */
  preview: z.string(),
  criteria: z.array(botCriterionSchema),
  /** The user's decision it waits on. */
  blocker: z
    .object({ text: z.string(), decisionId: decisionIdSchema, chat: chat.optional() })
    .optional(),
  changedAt: at,
  actions: z.array(botActionSchema),
  outputs: z.array(botFileRefSchema),
});

/** What a child runs on, on the login it was started with. */
const childSettingsSchema = z.object({
  modelId: wireId,
  reasoningEffort: reasoningEffortSchema.optional(),
  autonomy: autonomySchema,
});

export const botActivityDetailSchema = botActivityRowSchema.extend({
  goal: z.string(),
  scope: z.string(),
  source: z.object({ text: z.string(), at }),
  timeline: z.array(
    z.object({
      at,
      kind: z.enum(BOT_TIMELINE_KINDS),
      text: z.string(),
      /** What a `decision` would run, in full: a command, or the step as its harness words it. */
      command: z.string().optional(),
      chat: chat.optional(),
    }),
  ),
  children: z.array(
    childSettingsSchema.extend({
      chat,
      epoch: nonNegInt,
      role: z.enum(['reader', 'writer']),
      kind: childKindSchema,
      login: botLoginSchema,
      settingsRevision: revision,
      /** What was asked for and it takes with its next message. */
      pending: childSettingsSchema.optional(),
      state: z.enum(BOT_CHILD_STATES),
      /** It handed in the last thing it was given. An `idle` one without it has work left. */
      done: z.literal(true).optional(),
      title: z.string(),
      branch: nonEmptyStr.optional(),
    }),
  ),
  pullRequests: z.array(
    z.object({
      url: z.string().regex(githubPrUrl),
      head: nonEmptyStr,
      /** `unknown` once Bot stopped watching it before it was merged or closed. */
      state: z.enum(['open', 'merged', 'closed', 'unknown']),
      ci: z.enum(['passed', 'failed', 'pending', 'unknown']),
      owner: chat.optional(),
    }),
  ),
  /** The user's own chats and Projects Bot follows for it now. Bot picks and drops them by itself. */
  chats: z
    .array(
      z.object({
        /** Its appSessionId, or the Project's id. */
        chat,
        /** The user handed it to Bot, which allows its ordinary steps for them. */
        handled: z.literal(true).optional(),
      }),
    )
    .optional(),
  decisions: z.array(botDecisionViewSchema),
});

const reactionSchema = z.string().refine(isBotReaction, 'React with one emoji.');

export const botHomeMessageSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('user'),
    id: wireId,
    at,
    text: z.string(),
    delivery: z.enum(BOT_RECEIPT_STATES),
    /** When Bot took it in. */
    readAt: at.optional(),
    /** Bot's reaction to it. */
    reaction: reactionSchema.optional(),
    /** The ids of the teammates the user wrote it to, instead of to Bot. */
    to: z.array(nonEmptyStr).min(1).optional(),
  }),
  z.object({
    kind: z.literal('bot'),
    id: wireId,
    at,
    text: z.string(),
    segment: chat,
    /** The user's reaction to it. */
    reaction: reactionSchema.optional(),
  }),
  /** What a teammate answered in this chat. */
  z.object({
    kind: z.literal('teammate'),
    id: wireId,
    at,
    teammate: sessionTeammateSchema.omit({ own: true }),
    /** The teammate's own conversation, which the answer comes from. Absent when it could not be opened. */
    chat: chat.optional(),
    text: z.string(),
    /** Set when it could not answer, with the reason as the text. */
    failed: z.literal(true).optional(),
  }),
  /**
   * A teammate Bot offers, on one card that goes through its steps in place. Added once a saved
   * teammate has its id.
   */
  z.object({
    kind: z.literal('proposal'),
    id: wireId,
    at,
    /** `reading` lasts until Bot has tailored it to what the user wrote in `chats`. */
    step: z.enum(['offer', 'reading', 'ready', 'added', 'declined']),
    teammate: teammateSchema,
    /** Where Bot saw the need for it, and what `reading` reads. */
    chats: z.array(z.object({ id: chat, title: z.string(), at })).max(BOT_PROPOSAL_CHATS),
    habits: tailoredHabitsSchema,
    questions: tailoredQuestionsSchema,
    /** What the user could ask it first. */
    tryOn: nonEmptyStr.max(200).optional(),
  }),
  /** A line from DROIDEX: why a Home turn ended before it was done, after which Home goes on by itself. */
  z.object({
    kind: z.literal('notice'),
    id: wireId,
    at,
    text: nonEmptyStr,
    /** The Home chat that turn ran in. */
    segment: chat.optional(),
    /** Set when it says what the user's own message changed in Settings instead. */
    newSetting: z.literal(true).optional(),
    /** Set when the account ran out, and when it has room again. */
    limit: usageLimitSchema.optional(),
  }),
  /** Where a new Home segment or model begins, with the settings it runs on from there. */
  z.object({
    kind: z.literal('divider'),
    id: wireId,
    at,
    segment: chat,
    settings: botHomeSettingsSchema,
    /** What Home ran on until then. Absent at the start, and on dividers 1.8.1 and earlier saved. */
    previous: botHomeSettingsSchema.optional(),
  }),
]);

export const botSnapshotSchema = z.object({
  botId: botIdSchema,
  seq: nonNegInt,
  paused: z.boolean(),
  profile: botProfileSchema,
  instructions: botInstructionsSchema,
  memory: botMemorySchema,
  home: botHomeSchema,
  delegation: botDelegationSchema,
  rules: z.object({ items: z.array(botRuleSchema), revision }),
  /** What is still due, the next one first. */
  reminders: z.array(botReminderSchema),
  quota: z.array(botQuotaLineSchema),
  customize: z.array(botHarnessOptionSchema),
  /** Open and deferred decisions. */
  decisions: z.array(botDecisionViewSchema),
  activity: z.array(botActivityRowSchema),
});

export const botEventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('changed'),
    changes: botSnapshotSchema
      .pick({
        paused: true,
        profile: true,
        instructions: true,
        memory: true,
        home: true,
        delegation: true,
        rules: true,
        reminders: true,
        quota: true,
        customize: true,
      })
      .partial(),
  }),
  z.object({ kind: z.literal('activityChanged'), row: botActivityRowSchema }),
  z.object({ kind: z.literal('activityRemoved'), commitmentId: commitmentIdSchema }),
  z.object({ kind: z.literal('homeMessage'), message: botHomeMessageSchema }),
  z.object({ kind: z.literal('decisionChanged'), decision: botDecisionViewSchema }),
  z.object({ kind: z.literal('filesChanged'), rows: z.array(botFileRowSchema) }),
]);

const request = { requestId: wireId };
const commitment = { ...request, commitmentId: commitmentIdSchema, revision };
const expected = { ...request, expectedRevision: revision };
const optionalText = (max: number) => text(max).nullable().optional();

export const botCommandSchema = z.discriminatedUnion('type', [
  /** Creates the Bot on the first call. */
  z.object({ type: z.literal('bot.open'), ...request }).strict(),
  z.object({ type: z.literal('bot.snapshot'), ...request }).strict(),
  z.object({ type: z.literal('bot.home.read'), ...request, before: wireId.optional() }).strict(),
  z
    .object({
      type: z.literal('bot.home.send'),
      ...request,
      text: text(BOT_MESSAGE_LIMIT),
      /** The suggested task this message hands to Bot, which reads its brief too. */
      task: z
        .object({ workspace: absolutePath, key: text(64) })
        .strict()
        .optional(),
    })
    .strict(),
  /** Takes back a message Home has not been given yet. */
  z.object({ type: z.literal('bot.home.withdraw'), ...request, messageId: wireId }).strict(),
  z.object({ type: z.literal('bot.home.stop'), ...request }).strict(),
  /** The user's reaction to one of Bot's messages, which Bot hears. Null takes it back. */
  z
    .object({
      type: z.literal('bot.home.react'),
      ...request,
      messageId: wireId,
      reaction: reactionSchema.nullable(),
    })
    .strict(),
  /** A button on the card of a teammate Bot offers. `undo` takes back `notNow`. */
  z
    .object({
      type: z.literal('bot.proposal.answer'),
      ...request,
      messageId: wireId,
      answer: z.enum(['setUp', 'stop', 'notNow', 'undo']),
    })
    .strict(),
  z
    .object({
      type: z.literal('bot.home.updateSettings'),
      ...expected,
      expectedGeneration: nonNegInt,
      changes: botHomeChangesSchema,
      /** Interrupts a running Home turn instead of waiting for it to end. */
      interrupt: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('bot.activity.list'),
      ...request,
      status: z.array(z.enum(BOT_COMMITMENT_STATUSES)).optional(),
    })
    .strict(),
  z
    .object({ type: z.literal('bot.activity.read'), ...request, commitmentId: commitmentIdSchema })
    .strict(),
  z.object({ type: z.literal('bot.files.list'), ...request }).strict(),
  z.object({ type: z.literal('bot.files.open'), ...request, ref: botFileRefSchema }).strict(),
  /** A string sets a field, null resets it to the default, and an absent field stays. */
  z
    .object({
      type: z.literal('bot.profile.update'),
      ...expected,
      changes: z
        .object({
          name: optionalText(BOT_NAME_LIMIT),
          personality: optionalText(BOT_PERSONALITY_LIMIT),
          appearance: optionalText(200),
        })
        .strict()
        .refine((changes) => Object.keys(changes).length > 0),
    })
    .strict(),
  z
    .object({
      type: z.literal('bot.instructions.update'),
      ...expected,
      text: z.string().max(BOT_INSTRUCTIONS_LIMIT),
    })
    .strict(),
  /** The user's edit of what Bot remembers: the whole list, an item with its id or a new one without. */
  z
    .object({
      type: z.literal('bot.memory.update'),
      ...expected,
      items: z.array(
        z.object({ id: wireId.optional(), text: text(BOT_MEMORY_ITEM_LIMIT) }).strict(),
      ),
    })
    .strict(),
  z.object({ type: z.literal('bot.reminder.cancel'), ...request, reminderId: wireId }).strict(),
  z
    .object({
      type: z.literal('bot.delegation.update'),
      ...expected,
      delegation: botDelegationInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('bot.rules.update'),
      ...expected,
      rules: z.array(botRuleInputSchema),
    })
    .strict(),
  z.object({ type: z.literal('bot.pause'), ...request }).strict(),
  z.object({ type: z.literal('bot.resume'), ...request }).strict(),
  z.object({ type: z.literal('bot.restart'), ...request }).strict(),
  z.object({ type: z.literal('bot.commitment.cancel'), ...commitment }).strict(),
  z.object({ type: z.literal('bot.commitment.pause'), ...commitment }).strict(),
  z.object({ type: z.literal('bot.commitment.resume'), ...commitment }).strict(),
  z
    .object({
      type: z.literal('bot.commitment.steer'),
      ...commitment,
      text: text(BOT_MESSAGE_LIMIT),
    })
    .strict(),
  /** One page of what a chat of Bot's did, a child or Home itself, from the newest. */
  z
    .object({ type: z.literal('bot.chat.read'), ...request, chat, before: wireId.optional() })
    .strict(),
  z
    .object({
      type: z.literal('bot.chat.updateSettings'),
      ...expected,
      chat,
      epoch: nonNegInt,
      changes: childSettingsSchema
        .partial()
        .strict()
        .refine((changes) => Object.keys(changes).length > 0),
    })
    .strict(),
  /** A user stop, which Bot never resumes. */
  z.object({ type: z.literal('bot.chat.stop'), ...request, chat, epoch: nonNegInt }).strict(),
  z
    .object({
      type: z.literal('bot.decision.settle'),
      ...request,
      decisionId: decisionIdSchema,
      revision,
      choice: botDecisionChoiceSchema,
    })
    .strict(),
]);

const reply = { requestId: wireId };

const botResultSchema = z.discriminatedUnion('ok', [
  z.object({ type: z.literal('bot.result'), ...reply, ok: z.literal(true), seq: nonNegInt }),
  z.object({
    type: z.literal('bot.result'),
    ...reply,
    ok: z.literal(false),
    code: z.enum(BOT_RESULT_CODES),
    message: nonEmptyStr,
    /** What a stale request should have named; nothing changed. */
    current: z
      .object({
        revision: revision.optional(),
        epoch: nonNegInt.optional(),
        generation: nonNegInt.optional(),
        text: z.string().optional(),
      })
      .optional(),
  }),
]);

const fileOpenedBase = { type: z.literal('bot.files.opened'), ...reply, ref: botFileRefSchema };

/**
 * The decision as settling left it, replayed unchanged for a repeated request:
 * deferred by `later`, otherwise denied by `deny` or approved by any other choice.
 */
export const botDecisionSettledSchema = z.object({
  type: z.literal('bot.decision.settled'),
  ...reply,
  seq: nonNegInt,
  decision: botDecisionViewSchema.refine(({ state, settlement }) => {
    if (!settlement) return false;
    const { kind } = settlement.choice;
    if (kind === 'later') return state === 'deferred';
    return state === (kind === 'deny' ? 'denied' : 'approved');
  }),
});

/** Replies to `bot.*` commands, sent straight to the client that asked. */
export const botReplyTable = {
  'bot.snapshot': z.object({
    type: z.literal('bot.snapshot'),
    ...reply,
    snapshot: botSnapshotSchema,
  }),
  'bot.home.page': z.object({
    type: z.literal('bot.home.page'),
    ...reply,
    messages: z.array(botHomeMessageSchema),
    nextCursor: wireId.optional(),
  }),
  'bot.home.queued': z.object({ type: z.literal('bot.home.queued'), ...reply, messageId: wireId }),
  'bot.home.settings': z
    .object({
      type: z.literal('bot.home.settings'),
      ...reply,
      fields: homeSettingFieldsSchema,
      /** Absent until Home's first settings are confirmed; an applied field confirms them. */
      confirmed: botHomeSettingsSchema.optional(),
    })
    .refine(
      ({ fields, confirmed }) =>
        confirmed !== undefined || !Object.values(fields).some((f) => f.state === 'applied'),
    ),
  'bot.activity.rows': z.object({
    type: z.literal('bot.activity.rows'),
    ...reply,
    seq: nonNegInt,
    rows: z.array(botActivityRowSchema),
  }),
  'bot.activity.detail': z.object({
    type: z.literal('bot.activity.detail'),
    ...reply,
    seq: nonNegInt,
    detail: botActivityDetailSchema,
  }),
  'bot.files.rows': z.object({
    type: z.literal('bot.files.rows'),
    ...reply,
    seq: nonNegInt,
    rows: z.array(botFileRowSchema),
  }),
  'bot.files.opened': z.discriminatedUnion('availability', [
    z.object({
      ...fileOpenedBase,
      availability: z.literal('available'),
      /** The file to open, for a workspace ref; a Library ref opens by its id and version. */
      path: absolutePath.optional(),
      /** The worktree that file is in. */
      root: absolutePath.optional(),
      /** The workspace file differs from what Bot recorded. */
      changedSince: z.literal(true).optional(),
    }),
    z.object({ ...fileOpenedBase, availability: z.literal('missing') }),
    z.object({ ...fileOpenedBase, availability: z.literal('revoked') }),
  ]),
  'bot.chat.page': z.object({
    type: z.literal('bot.chat.page'),
    ...reply,
    chat,
    /** Oldest first. */
    rows: z.array(transcriptEventSchema),
    nextCursor: wireId.optional(),
  }),
  /** Each changed field as it stands now, and the revision the next change has to name. */
  'bot.chat.settings': z.object({
    type: z.literal('bot.chat.settings'),
    ...reply,
    chat,
    fields: z.record(z.enum(BOT_CHILD_SETTING_FIELDS), settingFieldSchema),
    settingsRevision: revision,
  }),
  'bot.decision.settled': botDecisionSettledSchema,
  'bot.result': botResultSchema,
};

/** One per store commit, `seq` up by exactly one, on the ordered event stream only. */
const botBatchSchema = z.object({
  type: z.literal('bot.batch'),
  botId: botIdSchema,
  seq: posInt,
  events: z.array(botEventSchema).min(1),
});

/**
 * What a chat of Bot's does as it happens: a row of its transcript, or whether
 * it runs a turn. Nothing keeps these, so a client that missed some reads the chat again.
 */
const botChatLiveSchema = z.object({
  type: z.literal('bot.chat.live'),
  chat,
  row: transcriptEventSchema.optional(),
  streaming: z.boolean().optional(),
});

export const botServerEventTable = {
  ...botReplyTable,
  'bot.batch': botBatchSchema,
  'bot.chat.live': botChatLiveSchema,
};
