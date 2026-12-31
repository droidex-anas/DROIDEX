import { z } from 'zod/v3';
import { COMPUTER_USE_LEVELS } from '../computerUse.js';
import { utf8ByteLength } from '../constants.js';

export const finiteNum = z.number().finite();
export const nonNegInt = z.number().int().safe().nonnegative();
export const posInt = z.number().int().safe().positive();
export const nonEmptyStr = z.string().min(1);
export const boundedStr = (max: number) => z.string().min(1).max(max);
export const boundedInt = (min: number, max: number) => z.number().int().safe().min(min).max(max);
export const plainRecord = z.record(z.string(), z.unknown());

export const wireId = boundedStr(128);
export const wireText = boundedStr(2_000);
export const appSessionIdSchema = boundedStr(200);
export const assetIdSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const timestampSchema = z.string().refine((v) => !Number.isNaN(Date.parse(v)));

export const computerAccessSchema = z.object({ reason: z.string() });
export const computerUseAppSchema = z.object({
  bundleId: z.string(),
  name: z.string(),
  level: z.enum(COMPUTER_USE_LEVELS),
});

export const autonomySchema = z.enum(['off', 'low', 'medium', 'high', 'bypass']);
export const reasoningEffortSchema = z.enum([
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
  'dynamic',
]);

export function textOfAtMost(maxBytes: number, message?: string) {
  return z
    .string()
    .refine(
      (value) => utf8ByteLength(value) <= maxBytes,
      message !== undefined ? { message } : undefined,
    );
}
