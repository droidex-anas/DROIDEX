import { z } from 'zod/v3';
import { finiteNum, nonEmptyStr, nonNegInt, posInt, wireId } from './primitives.js';
import { pullRequestUpdateSchema } from './pullRequests.js';

const kitActivitySchema = z.object({
  id: z.string(),
  version: posInt,
  status: z.enum(['saved', 'proposed', 'applied']),
});

const canvasActivitySchema = z.object({
  toolUseId: z.string(),
  message: z.string(),
  action: z.enum(['create', 'write', 'inspect', 'arrange', 'remove', 'annotate', 'theme', 'image']),
  state: z.enum(['running', 'completed', 'failed']),
  designIds: z.array(z.string()),
  canvasId: z.string().optional(),
  title: z.string().optional(),
  revisionId: z.string().optional(),
  firstArtifact: z.literal(true).optional(),
  designSystem: kitActivitySchema.optional(),
});

const textUpdateSchema = z.object({
  messageId: nonEmptyStr,
  kind: z.enum(['delta', 'snapshot']),
});

export const modelSwitchSchema = z.object({
  from: z.string(),
  to: z.string(),
  cause: z.enum(['harness', 'usage_limit']).optional(),
});

const nonNegFiniteNum = z.number().finite().nonnegative();
const posFiniteNum = z.number().finite().positive();

export const transcriptTurnRangeSchema = z
  .object({
    start: nonNegInt,
    end: nonNegInt,
  })
  .refine((r) => r.start <= r.end);

export const transcriptTurnOutlineSchema = z
  .object({
    turnIndex: nonNegInt,
    promptEventId: z.string(),
    label: z.string(),
    reply: z.string().optional(),
    startSeq: nonNegFiniteNum,
    endSeq: nonNegFiniteNum,
    estimatedHeightPx: posFiniteNum,
    promptLines: nonNegFiniteNum,
    replyLines: nonNegFiniteNum,
    hasWorkFold: z.boolean().optional(),
  })
  .refine((o) => o.startSeq <= o.endSeq);

export const transcriptEventSchema = z
  .object({
    id: z.string(),
    appSessionId: z.string(),
    sourceSessionId: z.string(),
    role: z.string(),
    kind: z.string(),
    ts: finiteNum,
    errorKind: z.literal('usage_limit').optional(),
    resetsAt: nonNegInt.optional(),
    pollsChildSessionId: z.string().optional(),
    parentToolUseId: z.string().optional(),
    interrupted: z.literal(true).optional(),
    pullRequestUpdate: pullRequestUpdateSchema.optional(),
    transient: z.literal(true).optional(),
    forkPointId: z.string().optional(),
    steerId: z.string().optional(),
    deliveryId: wireId.optional(),
    answeredBy: z.object({ kind: z.literal('bot'), homeGeneration: nonNegInt }).optional(),
    sideChatReplies: z.array(z.string()).optional(),
    canvasFrames: z.array(z.string()).optional(),
    canvasComponents: z.array(z.string()).optional(),
    canvasActivity: canvasActivitySchema.optional(),
    modelSwitch: modelSwitchSchema.optional(),
    newSetting: z.literal(true).optional(),
    textUpdate: textUpdateSchema.optional(),
    text: z.unknown().optional(),
    author: z.unknown().optional(),
    spoken: z.unknown().optional(),
  })
  .refine(
    (e) =>
      (e.pullRequestUpdate === undefined || e.kind === 'status') &&
      (e.textUpdate === undefined ||
        ((e.kind === 'text' || e.kind === 'thinking') &&
          typeof e.text === 'string' &&
          e.author === undefined &&
          (e.spoken === undefined || e.spoken === false))),
  )
  // A Bot delivery id or a Bot answer marks a user row only.
  .refine((e) => (e.deliveryId === undefined && e.answeredBy === undefined) || e.author === 'user');
