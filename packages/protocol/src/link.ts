import { z } from 'zod/v3';

export const pcKindSchema = z.enum(['computer', 'worker']);
export type PcKind = z.infer<typeof pcKindSchema>;
export const pcIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const sig = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
// Strict so a private key can never pass as a public one.
export const pcKeySchema = z
  .object({ kty: z.literal('EC'), crv: z.literal('P-256'), x: pcIdSchema, y: pcIdSchema })
  .strict();
// One line without invisible characters, so a name cannot spoof another on screen.
const name = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
export const pcNameSchema = name.max(40);
export const MAX_LIST_ADDED = 128;
export const MAX_LIST_REMOVED = 600;
export const MAX_VIA = 16;
const via = z.array(pcIdSchema).max(MAX_VIA).optional();
const uuid = z.string().uuid();

export const addedPcSchema = z.object({
  key: pcKeySchema,
  name: name.max(50),
  kind: pcKindSchema,
  addedAt: z.number().int(),
  addedBy: pcIdSchema,
  via,
  signature: sig,
});
export type AddedPc = z.infer<typeof addedPcSchema>;
export const removedPcSchema = z.object({
  id: pcIdSchema,
  removedAt: z.number().int(),
  removedBy: pcIdSchema,
  via,
  signature: sig,
});
export type RemovedPc = z.infer<typeof removedPcSchema>;
export const signedListSchema = z.object({
  added: z.array(addedPcSchema).max(MAX_LIST_ADDED + 1),
  removed: z.array(removedPcSchema).max(MAX_LIST_REMOVED),
});
export type SignedList = z.infer<typeof signedListSchema>;

export const linkHelloSchema = z.object({
  type: z.literal('hello'),
  key: pcKeySchema,
  name: pcNameSchema,
  signature: sig,
  startId: uuid,
  join: z.string().max(100).optional(),
});
export type LinkHello = z.infer<typeof linkHelloSchema>;
const refusedSchema = z.object({
  type: z.literal('refused'),
  reason: z.string().max(500),
  removal: removedPcSchema.optional(),
});
export type LinkRefused = z.infer<typeof refusedSchema>;
const welcomeSchema = z.object({
  type: z.literal('welcome'),
  name: pcNameSchema,
  kind: pcKindSchema,
  startId: uuid,
});
export type LinkWelcome = z.infer<typeof welcomeSchema>;
export const linkGreetingSchema = z.discriminatedUnion('type', [
  welcomeSchema,
  z.object({ type: z.literal('waiting') }),
  refusedSchema,
]);
export type LinkGreeting = z.infer<typeof linkGreetingSchema>;

const callSchema = z.object({
  type: z.literal('call'),
  id: uuid,
  method: z.string().max(100),
  input: z.unknown(),
  startId: uuid,
  age: z.number().nonnegative(),
});
export type LinkCall = z.infer<typeof callSchema>;
const ans = z.object({ type: z.literal('answer'), id: uuid });
const answerSchema = z.discriminatedUnion('ok', [
  ans.extend({ ok: z.literal(true), value: z.unknown() }),
  ans.extend({
    ok: z.literal(false),
    error: z.string().max(2000),
    /** It was not started now, but a new call may be. */
    mayRetry: z.literal(true).optional(),
  }),
]);
export type LinkAnswer = z.infer<typeof answerSchema>;
export const linkMessageSchema = z.union([callSchema, answerSchema, refusedSchema]);
