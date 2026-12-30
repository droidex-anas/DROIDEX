import { z } from 'zod/v3';
import { parseBotLook } from '../bots.js';
import { autonomySchema, reasoningEffortSchema } from './primitives.js';
import { droidProfileSchema, providerKindSchema } from './providers.js';

// A part that is no longer offered is swapped, so it never costs a saved teammate.
const lookSchema = z.unknown().transform((value, context) => {
  const look = parseBotLook(value, '');
  if (look) return look;
  context.addIssue({ code: z.ZodIssueCode.custom, message: 'Not a face.' });
  return z.NEVER;
});

/** The name is what the user types after @, so it holds no spaces. */
const nameSchema = z
  .string()
  .regex(/^[\p{L}\p{N}_-]{1,40}$/u, 'A name takes 1 to 40 letters, digits, dashes or underscores.');

export const teammateSchema = z.object({
  id: z.string().min(1).max(80),
  name: nameSchema,
  look: lookSchema,
  /** One line, shown beside the name. Agents read it to pick the right one. */
  about: z.string().max(200),
  instructions: z.string().max(8_192),
  /** `same` and `other` are read from the calling chat, each time. */
  ai: z.discriminatedUnion('use', [
    z.object({ use: z.literal('same') }),
    z.object({ use: z.literal('other') }),
    z.object({
      use: z.literal('picked'),
      harness: providerKindSchema,
      droidProfile: droidProfileSchema.optional(),
      model: z.string().min(1).max(200).optional(),
      effort: reasoningEffortSchema.optional(),
    }),
  ]),
  autonomy: autonomySchema,
  /** Who acts on its answer: the calling chat's agent, or only the user. */
  answersTo: z.enum(['agent', 'user']),
  /** The preset it came from, which Reset goes back to. */
  preset: z.enum(['qa', 'reviewer', 'triager', 'designer', 'writer', 'researcher']).optional(),
});

/** What a chat keeps of its teammate, so it still has a name and a face once that is deleted. */
export const sessionTeammateSchema = teammateSchema.pick({ id: true, name: true, look: true });
