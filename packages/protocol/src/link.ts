import { z } from 'zod/v3';

// Everything two linked PCs say to each other. Each side checks it on arrival.

/** A `computer` may ask other PCs to work. A `worker` only does what it is asked. */
export const pcKindSchema = z.enum(['computer', 'worker']);
export type PcKind = z.infer<typeof pcKindSchema>;

/** The fingerprint of a PC's public key. */
export const pcIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const signatureSchema = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
const keyPartSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** Strict, so that a private key can never pass as a public one. */
export const pcKeySchema = z
  .object({ kty: z.literal('EC'), crv: z.literal('P-256'), x: keyPartSchema, y: keyPartSchema })
  .strict();

/** One line without invisible characters, so a name cannot pose as something else on screen. */
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
/** The name a PC gives itself. */
export const pcNameSchema = nameSchema.max(40);

export const MAX_LIST_ADDED = 128;
export const MAX_LIST_REMOVED = 600;
export const MAX_VIA = 16;

export const addedPcSchema = z.object({
  key: pcKeySchema,
  // Room for the number that tells two PCs with one name apart.
  name: nameSchema.max(50),
  kind: pcKindSchema,
  addedAt: z.number().int(),
  addedBy: pcIdSchema,
  /** Computers this PC came through, oldest first, since a user's computer last signed it anew. */
  via: z.array(pcIdSchema).max(MAX_VIA).optional(),
  signature: signatureSchema,
});
export type AddedPc = z.infer<typeof addedPcSchema>;

export const removedPcSchema = z.object({
  id: pcIdSchema,
  removedAt: z.number().int(),
  removedBy: pcIdSchema,
  via: z.array(pcIdSchema).max(MAX_VIA).optional(),
  signature: signatureSchema,
});
export type RemovedPc = z.infer<typeof removedPcSchema>;

export const signedListSchema = z.object({
  added: z.array(addedPcSchema).max(MAX_LIST_ADDED + 1),
  removed: z.array(removedPcSchema).max(MAX_LIST_REMOVED),
});
export type SignedList = z.infer<typeof signedListSchema>;

/** New each time DROIDEX starts on a PC, so a caller notices that it restarted. */
const startIdSchema = z.string().uuid();

/** The first message on a link. The signature covers this one connection. */
export const linkHelloSchema = z.object({
  type: z.literal('hello'),
  key: pcKeySchema,
  name: pcNameSchema,
  signature: signatureSchema,
  startId: startIdSchema,
  /** The secret of a join link, from a PC that is not on the list yet. */
  join: z.string().max(100).optional(),
});
export type LinkHello = z.infer<typeof linkHelloSchema>;

const refusedSchema = z.object({
  type: z.literal('refused'),
  reason: z.string().max(500),
  /** The signed entry that removed the PC being refused. */
  removal: removedPcSchema.optional(),
});
export type LinkRefused = z.infer<typeof refusedSchema>;

const welcomeSchema = z.object({
  type: z.literal('welcome'),
  name: pcNameSchema,
  /** What the calling PC is on the other one's list. */
  kind: pcKindSchema,
  startId: startIdSchema,
});
export type LinkWelcome = z.infer<typeof welcomeSchema>;

/** What a PC answers to a hello. `waiting` means that its user is asked first. */
export const linkGreetingSchema = z.discriminatedUnion('type', [
  welcomeSchema,
  z.object({ type: z.literal('waiting') }),
  refusedSchema,
]);
export type LinkGreeting = z.infer<typeof linkGreetingSchema>;

const callSchema = z.object({
  type: z.literal('call'),
  id: z.string().uuid(),
  method: z.string().max(100),
  input: z.unknown(),
  /** The start of the answering PC that this call was first meant for. */
  startId: startIdSchema,
  /** How long ago the call was first sent, in ms. */
  age: z.number().nonnegative(),
});
export type LinkCall = z.infer<typeof callSchema>;

const answerSchema = z.object({ type: z.literal('answer'), id: z.string().uuid() });
const answerSchemas = z.discriminatedUnion('ok', [
  answerSchema.extend({ ok: z.literal(true), value: z.unknown() }),
  answerSchema.extend({
    ok: z.literal(false),
    error: z.string().max(2000),
    /** It was not started now, but a new call may be. */
    mayRetry: z.literal(true).optional(),
  }),
]);
export type LinkAnswer = z.infer<typeof answerSchemas>;

/** What either side may send on an open link. */
export const linkMessageSchema = z.union([callSchema, answerSchemas, refusedSchema]);

/** A piece of a big message, so that small ones can go in between. */
export const linkPartSchema = z.object({
  type: z.literal('part'),
  text: z.string(),
  last: z.boolean(),
});
