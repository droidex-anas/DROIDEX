import { z } from 'zod/v3';
import { parseBotLook } from '../bots.js';
import { TEAMMATE_INSTRUCTIONS_LIMIT, TEAMMATE_NAME } from '../teammates.js';
import { autonomySchema, reasoningEffortSchema } from './primitives.js';
import { droidProfileSchema, providerKindSchema } from './providers.js';

// A part that is no longer offered is swapped, so it never costs a saved teammate.
const lookSchema = z.unknown().transform((value, context) => {
  const look = parseBotLook(value, '');
  if (look) return look;
  context.addIssue({ code: z.ZodIssueCode.custom, message: 'Not a face.' });
  return z.NEVER;
});

const nameSchema = z
  .string()
  .regex(TEAMMATE_NAME, 'A name takes 1 to 40 letters, digits, dashes or underscores.');

export const teammateSchema = z.object({
  /** Names its folder too. */
  id: z
    .string()
    .regex(/^[\p{L}\p{N}_-]{1,80}$/u, 'An id takes letters, digits, dashes or underscores.'),
  name: nameSchema,
  look: lookSchema,
  /** One line, shown beside the name. Agents read it to pick the right one. */
  about: z.string().max(200),
  instructions: z.string().max(TEAMMATE_INSTRUCTIONS_LIMIT),
  /** How it introduces itself: its first words in its conversation, which it knows it said. */
  hello: z.string().trim().min(1).max(300).optional(),
  /** What to ask it first, each ready to send. */
  starters: z.array(z.string().trim().min(1).max(100)).max(3).optional(),
  /** `auto` picks a model for each chat it opens. */
  ai: z.discriminatedUnion('use', [
    z.object({ use: z.literal('auto') }),
    z.object({
      use: z.literal('picked'),
      harness: providerKindSchema,
      droidProfile: droidProfileSchema.optional(),
      model: z.string().min(1).max(200).optional(),
      effort: reasoningEffortSchema.optional(),
    }),
  ]),
  autonomy: autonomySchema,
  /** It also starts by itself on each pull request a chat opens. */
  onPullRequest: z.literal(true).optional(),
  /** The preset it came from, which Reset goes back to. */
  preset: z.enum(['qa', 'reviewer', 'triager', 'designer', 'writer', 'researcher']).optional(),
});

/** What a chat keeps of its teammate, so it still has a name and a face once that is deleted. */
export const sessionTeammateSchema = teammateSchema
  .pick({ id: true, name: true, look: true })
  .extend({
    /** Its lasting conversation with the user, not a job from another chat. */
    own: z.literal(true).optional(),
  });

const requestId = z.string().min(1).max(128);
export const teammatesCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('teammates.list') }).strict(),
  /** Asks for the last answer of a chat the window has not read, sent as `teammates.reply`. */
  z.object({ type: z.literal('teammates.readReply'), appSessionId: z.string() }).strict(),
  /** Asks what a teammate on Auto, saved or only offered, would run on now, sent as `teammates.choice`. */
  z.object({ type: z.literal('teammates.choose'), teammate: teammateSchema }).strict(),
  /** Asks what a teammate remembers, sent as `teammates.memory`. */
  z.object({ type: z.literal('teammates.readMemory'), id: z.string().min(1) }).strict(),
  /** Adds a note without `lineId`, rewords one with `lineId` and `text`, or removes one with `lineId` alone. */
  z
    .object({
      type: z.literal('teammates.editMemory'),
      requestId,
      id: z.string().min(1),
      lineId: z.string().min(1).optional(),
      text: z.string().min(1).max(300).optional(),
    })
    .strict(),
  z.object({ type: z.literal('teammates.save'), requestId, teammate: teammateSchema }).strict(),
  z.object({ type: z.literal('teammates.remove'), requestId, id: z.string().min(1) }).strict(),
  /** Makes a teammate the preset it came from again. */
  z.object({ type: z.literal('teammates.reset'), requestId, id: z.string().min(1) }).strict(),
]);
