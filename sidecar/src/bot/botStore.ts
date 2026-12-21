import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BOT_INSTRUCTIONS_LIMIT,
  BOT_RECEIPT_STATES,
  type BotActivityRow,
  type BotDecisionView,
} from '@droidex/protocol';
import {
  botActivityRowSchema,
  botDecisionViewSchema,
  botSnapshotSchema,
} from '@droidex/protocol/wire';
import { z } from 'zod/v3';
import { writeFileAtomically } from '../projects/atomicWrite.js';

const VERSION = 1;
const counter = z.number().int().nonnegative().safe();

const decisionSchema = botDecisionViewSchema
  .extend({
    policyRevision: counter,
    bindingEpoch: counter.optional(),
    // Recovery uses the grant path when the native callback is gone, even after deferral.
    callbackGone: z.literal(true).optional(),
    settlement: botDecisionViewSchema.shape.settlement
      .unwrap()
      .extend({ eventId: z.string().min(1) })
      .optional(),
  })
  .refine(
    (decision) =>
      decision.subject.kind === 'user-choice'
        ? decision.bindingEpoch === undefined
        : decision.bindingEpoch !== undefined,
    'Only child decisions bind to an epoch',
  )
  .refine(
    ({ state, settlement, result }) =>
      state !== 'settling' ||
      (result === undefined &&
        (settlement?.choice.kind === 'approve' || settlement?.choice.kind === 'deny')),
    'Settling requires an unresolved approval or denial',
  );

export type BotDecision = z.infer<typeof decisionSchema>;

export function decisionView(decision: BotDecision): BotDecisionView {
  const { id, revision, commitmentId, subject, gate, state, settlement, result, createdAt } =
    decision;
  return {
    id,
    revision,
    commitmentId,
    subject,
    gate,
    state,
    result,
    createdAt,
    ...(settlement && {
      settlement: { by: settlement.by, choice: settlement.choice, at: settlement.at },
    }),
  };
}

const commitmentSchema = botActivityRowSchema
  .omit({ actions: true })
  .extend({
    goal: z.string(),
    scope: z.string(),
    createdAt: counter,
    criteriaFrozenAt: counter.optional(),
  })
  .strict();

export type BotCommitment = z.infer<typeof commitmentSchema>;

export function activityRow(commitment: BotCommitment): BotActivityRow {
  const {
    status,
    commitmentId,
    revision,
    title,
    sourceMessageId,
    preview,
    criteria,
    blocker,
    changedAt,
    outputs,
  } = commitment;
  const actions: BotActivityRow['actions'] = [];
  if (status !== 'verified' && status !== 'failed' && status !== 'cancelled') {
    actions.push(
      { command: 'bot.commitment.cancel', commitmentId, revision },
      {
        command: status === 'paused' ? 'bot.commitment.resume' : 'bot.commitment.pause',
        commitmentId,
        revision,
      },
      { command: 'bot.commitment.steer', commitmentId, revision },
    );
  }
  return {
    status,
    commitmentId,
    revision,
    title,
    sourceMessageId,
    preview,
    criteria,
    blocker,
    changedAt,
    outputs,
    actions,
  };
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const json: z.ZodType<Json> = z.lazy(() =>
  z.union([z.null(), z.boolean(), z.number().finite(), z.string(), z.array(json), z.record(json)]),
);

const intentSchema = z
  .object({
    actionId: z.string().min(1),
    fingerprint: z.string().min(1),
    state: z.enum(BOT_RECEIPT_STATES),
    destination: json.optional(),
    result: json.optional(),
  })
  .strict();

export type BotIntent = z.infer<typeof intentSchema>;

const recordSchema = botSnapshotSchema
  .omit({
    activity: true,
    decisions: true,
    quota: true,
    customize: true,
  })
  .extend({
    seq: counter,
    policyRevision: counter,
    commitments: z.array(commitmentSchema),
    decisions: z.array(decisionSchema),
    intents: z.array(intentSchema),
    admission: z.object({ lastAdmittedAt: z.record(counter) }).strict(),
  })
  .strict();

const documentSchema = z.object({ version: z.literal(VERSION), bot: recordSchema }).strict();
const versionSchema = z.object({ version: counter });

export type BotRecord = z.infer<typeof recordSchema>;

export function newBotRecord(): BotRecord {
  return {
    botId: randomUUID(),
    seq: 0,
    paused: false,
    profile: { revision: 0 },
    instructions: { revision: 0, text: '', limit: BOT_INSTRUCTIONS_LIMIT },
    home: { generation: 0, settingsRevision: 0, busy: false, queued: [] },
    delegation: {
      revision: 0,
      logins: [],
      pins: [],
      depthModels: [],
      workspaces: [],
      unmetered: false,
      extraUsage: false,
      claudeShell: false,
      quotaShare: 90,
    },
    rules: { revision: 0, items: [] },
    policyRevision: 0,
    commitments: [],
    decisions: [],
    intents: [],
    admission: { lastAdmittedAt: {} },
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
      return documentSchema.parse(data).bot;
    } catch (cause) {
      throw new Error(
        `Cannot load Bot store at ${this.path}. Preserve the file and restore a valid copy or use a DROIDEX version that supports it. ${cause instanceof Error ? cause.message : ''}`,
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
