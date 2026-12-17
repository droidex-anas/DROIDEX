import { z } from 'zod';

export const WORKER_LABEL_LIMIT = 40;
export const artifactKind = z.enum(['doc', 'table', 'image', 'file', 'change', 'design']);
export const savableArtifactKind = artifactKind.exclude(['design']);

export function defaultWorkerLabel(owner: string) {
  return Array.from(owner).slice(0, WORKER_LABEL_LIMIT).join('').trimEnd();
}

// Unlike Zod's max (UTF-16 units), a Unicode pattern counts JSON Schema characters.
export const bounded = (max: number) =>
  z
    .string()
    .regex(
      new RegExp(`^[\\s\\S]{0,${String(max)}}$`, 'u'),
      `the limit is ${max.toLocaleString('en-US')}.`,
    );
export const text = (max: number) =>
  bounded(max)
    .min(1)
    .refine((value) => /\S/.test(value), 'Give non-blank text.');

export const workerId = z
  .string()
  .max(17)
  .regex(/^W[1-9][0-9]*$/, 'Use a worker id such as W1.');

export const gateInput = z
  .object({
    kind: z.enum(['merge-to-main', 'deploy', 'delete', 'spend', 'send-outside', 'change-goal']),
    what: text(300),
    command: text(500).optional(),
    why: text(300),
  })
  .strict();
