import { z } from 'zod/v3';

export const prStates = ['open', 'ready-to-merge', 'merged', 'closed'] as const;

export const evidenceTargetSchema = z
  .object({
    pr: z.string().min(1).optional(),
    prState: z.enum(prStates).optional(),
    localCheck: z.literal(true).optional(),
  })
  .strict();

export type EvidenceTarget = z.infer<typeof evidenceTargetSchema>;

export const artifactOriginSchema = z
  .object({
    chat: z.string().uuid(),
    worktree: z.string().min(1),
    head: z.string().min(1),
    reviewPr: z.string().min(1).optional(),
    reviewedHead: z.string().min(1).optional(),
  })
  .strict();

export type ArtifactOrigin = z.infer<typeof artifactOriginSchema>;

export const finishReceiptSchema = z
  .object({ revision: z.number().int().nonnegative(), request: z.string().min(1) })
  .strict();
