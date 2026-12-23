import { z } from 'zod/v3';

export const prStates = ['open', 'ready-to-merge', 'merged', 'closed'] as const;

export const evidenceTargetSchema = z
  .object({
    pr: z.string().min(1).optional(),
    prState: z.enum(prStates).optional(),
  })
  .strict();

export type EvidenceTarget = z.infer<typeof evidenceTargetSchema>;

export const artifactOriginSchema = z
  .object({
    chat: z.string().uuid(),
    worktree: z.string().min(1),
    head: z.string().min(1),
    /** The pull request it reviews, whose head was `head` when it was saved. */
    reviewPr: z.string().min(1).optional(),
  })
  .strict();

export type ArtifactOrigin = z.infer<typeof artifactOriginSchema>;

export const finishReceiptSchema = z
  .object({ revision: z.number().int().nonnegative(), request: z.string().min(1) })
  .strict();
