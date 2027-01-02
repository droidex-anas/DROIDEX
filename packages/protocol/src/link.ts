import { z } from 'zod/v3';

export const pcKindSchema = z.enum(['computer', 'worker']);
export type PcKind = z.infer<typeof pcKindSchema>;
export const pcIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const joinSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const base64Of64Bytes = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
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
// Check length before walking entries so an oversized page is refused unread.
const boundedArray = <T extends z.ZodTypeAny>(item: T, max: number) =>
  z.custom<z.input<T>[]>((v) => Array.isArray(v) && v.length <= max).pipe(z.array(item));
const uuid = z.string().uuid();

export const MAX_CHILDREN = 32;
export const MAX_PAGE_ENTRIES = MAX_CHILDREN + 1;

export const pagePcSchema = z.object({
  key: pcKeySchema,
  name: pcNameSchema,
  kind: pcKindSchema,
});
export type PagePc = z.infer<typeof pagePcSchema>;
export const pageSchema = boundedArray(pagePcSchema, MAX_PAGE_ENTRIES);
export type Page = z.infer<typeof pageSchema>;

export const linkHelloSchema = z.object({
  type: z.literal('hello'),
  key: pcKeySchema,
  name: pcNameSchema,
  signature: base64Of64Bytes,
  startId: uuid,
  join: joinSecretSchema.optional(),
});
export type LinkHello = z.infer<typeof linkHelloSchema>;
export const linkRefusedSchema = z.object({
  type: z.literal('refused'),
  reason: remoteText(500),
  notListed: z.boolean().optional(),
});
export type LinkRefused = z.infer<typeof linkRefusedSchema>;
const welcomeSchema = z.object({
  type: z.literal('welcome'),
  name: pcNameSchema,
  kind: pcKindSchema,
  startId: uuid,
});
export const linkGreetingSchema = z.discriminatedUnion('type', [welcomeSchema, linkRefusedSchema]);
export type LinkGreeting = z.infer<typeof linkGreetingSchema>;

// Between a PC that shows a code and the computer it was typed on, in this order. Both send
// their share and proof, and the computer's come first.
export const codeShareSchema = z.object({ share: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export const codeProofSchema = z.object({ proof: base64Of64Bytes });
export const codeShownBySchema = codeProofSchema.extend({ name: pcNameSchema, kind: pcKindSchema });
export const codeTypedBySchema = z.object({ name: pcNameSchema });
/** Lets the new PC join that computer, once. */
export const invitationSchema = z.object({ id: pcIdSchema, secret: joinSecretSchema });
export type Invitation = z.infer<typeof invitationSchema>;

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
    error: remoteText(2000),
    /** It was not started now, but a new call may be. */
    mayRetry: z.literal(true).optional(),
  }),
]);
export type LinkAnswer = z.infer<typeof answerSchema>;
export const linkMessageSchema = z.union([callSchema, answerSchema, linkRefusedSchema]);
