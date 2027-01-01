import { z } from 'zod/v3';

// Everything two linked PCs say to each other. Each side checks it on arrival.

/** A `computer` may ask other PCs to work. A `worker` only does what it is asked. */
export const pcKindSchema = z.enum(['computer', 'worker']);
export type PcKind = z.infer<typeof pcKindSchema>;

/** The fingerprint of a PC's public key. */
export const pcIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const signatureSchema = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
const keyPartSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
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

export const addedPcSchema = z
  .object({
    key: pcKeySchema,
    // Room for the number that tells two PCs with one name apart.
    name: nameSchema.max(50),
    kind: pcKindSchema,
    addedAt: z.number().int(),
    addedBy: pcIdSchema,
    signature: signatureSchema,
  })
  .strict();
export type AddedPc = z.infer<typeof addedPcSchema>;

export const removedPcSchema = z
  .object({
    id: pcIdSchema,
    removedAt: z.number().int(),
    removedBy: pcIdSchema,
    signature: signatureSchema,
  })
  .strict();
export type RemovedPc = z.infer<typeof removedPcSchema>;

export const signedListSchema = z
  .object({ added: z.array(addedPcSchema).max(200), removed: z.array(removedPcSchema).max(2000) })
  .strict();
export type SignedList = z.infer<typeof signedListSchema>;

/** New each time DROIDEX starts on a PC, so a caller notices that it restarted. */
const startIdSchema = z.string().uuid();

/** The first message on a link. The signature covers this one connection. */
export const linkHelloSchema = z
  .object({
    type: z.literal('hello'),
    key: pcKeySchema,
    name: pcNameSchema,
    signature: signatureSchema,
    startId: startIdSchema,
    /** The secret of a join link, from a PC that is not on the list yet. */
    join: z.string().max(100).optional(),
  })
  .strict();
export type LinkHello = z.infer<typeof linkHelloSchema>;

const refusedSchema = z
  .object({
    type: z.literal('refused'),
    reason: z.string().max(500),
    /** The signed entry that removed the PC being refused. */
    removal: removedPcSchema.optional(),
  })
  .strict();
export type LinkRefused = z.infer<typeof refusedSchema>;

/** What a PC answers to a hello. `kind` is what the caller is on its list. */
export const linkGreetingSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('welcome'),
      name: pcNameSchema,
      kind: pcKindSchema,
      startId: startIdSchema,
    })
    .strict(),
  z.object({ type: z.literal('waiting') }).strict(),
  refusedSchema,
]);
export type LinkGreeting = z.infer<typeof linkGreetingSchema>;
export type LinkWelcome = Extract<LinkGreeting, { type: 'welcome' }>;

const linkCallSchema = z
  .object({
    type: z.literal('call'),
    id: z.string().uuid(),
    method: z.string().max(100),
    input: z.unknown(),
    /** The start of the answering PC that this call was first meant for. */
    startId: startIdSchema,
    /** How long ago the call was first sent, in ms. */
    age: z.number().nonnegative(),
  })
  .strict();
export type LinkCall = z.infer<typeof linkCallSchema>;

const linkAnswerSchema = z.discriminatedUnion('ok', [
  z
    .object({
      type: z.literal('answer'),
      id: z.string().uuid(),
      ok: z.literal(true),
      value: z.unknown(),
    })
    .strict(),
  z
    .object({
      type: z.literal('answer'),
      id: z.string().uuid(),
      ok: z.literal(false),
      error: z.string().max(2000),
    })
    .strict(),
]);
export type LinkAnswer = z.infer<typeof linkAnswerSchema>;

/** What either side may send on an open link. */
export const linkMessageSchema = z.union([linkCallSchema, linkAnswerSchema, refusedSchema]);

/** A piece of a big message, so that small ones can go in between. */
export const linkPartSchema = z
  .object({ type: z.literal('part'), text: z.string(), last: z.boolean() })
  .strict();
