import { z } from 'zod/v3';

export const pcKindSchema = z.enum(['computer', 'worker']);
export type PcKind = z.infer<typeof pcKindSchema>;
export const pcIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const joinSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const sig = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
// Strict so a private key can never pass as a public one.
export const pcKeySchema = z
  .object({ kty: z.literal('EC'), crv: z.literal('P-256'), x: pcIdSchema, y: pcIdSchema })
  .strict();
export type PcKey = z.infer<typeof pcKeySchema>;
// One line without invisible characters, so a name cannot spoof another on screen.
const name = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
export const pcNameSchema = name.max(40);
const remoteText = (max: number) =>
  z
    .string()
    .max(max)
    .transform((text) => text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').trim());
// Check length before walking entries so an oversized array never builds millions of issues.
const boundedArray = <T extends z.ZodTypeAny>(item: T, max: number) =>
  z.custom<z.input<T>[]>((v) => Array.isArray(v) && v.length <= max).pipe(z.array(item));
const uuid = z.string().uuid();

export const MAX_PCS = 32;
export const MAX_OWN_REMOVALS = 100;
export const MAX_HEARD_REMOVALS = 100;
export const MAX_REMOVALS = MAX_OWN_REMOVALS + MAX_HEARD_REMOVALS;

export const syncPcSchema = z.object({
  key: pcKeySchema,
  name: name.max(50),
  kind: pcKindSchema,
});
export type SyncPc = z.infer<typeof syncPcSchema>;
export const syncRemovalSchema = z.object({
  pc: pcIdSchema,
  keep: boundedArray(pcIdSchema, MAX_PCS + 1),
});
export const syncListSchema = z.object({
  pcs: boundedArray(syncPcSchema, MAX_PCS),
  removals: boundedArray(syncRemovalSchema, MAX_REMOVALS),
});
export type SyncList = z.infer<typeof syncListSchema>;

export const linkHelloSchema = z.object({
  type: z.literal('hello'),
  key: pcKeySchema,
  name: pcNameSchema,
  signature: sig,
  startId: uuid,
  join: joinSecretSchema.optional(),
});
export type LinkHello = z.infer<typeof linkHelloSchema>;
const refusedSchema = z.object({
  type: z.literal('refused'),
  reason: remoteText(500),
  isRemoved: z.boolean().optional(),
});
export type LinkRefused = z.infer<typeof refusedSchema>;
const welcomeSchema = z.object({
  type: z.literal('welcome'),
  name: pcNameSchema,
  kind: pcKindSchema,
  startId: uuid,
});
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
  ans.extend({ ok: z.literal(false), error: remoteText(2000) }),
]);
export type LinkAnswer = z.infer<typeof answerSchema>;
export const linkMessageSchema = z.union([callSchema, answerSchema, refusedSchema]);
