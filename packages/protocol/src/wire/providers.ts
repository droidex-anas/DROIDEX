import { z } from 'zod/v3';
import { PROVIDER_KINDS } from '../harnesses.js';
import { DROID_PROFILES, PROVIDER_READINESS } from '../providers.js';
import { finiteNum, nonEmptyStr, nonNegInt } from './primitives.js';

export const providerKindSchema = z.enum(PROVIDER_KINDS);
export const droidProfileSchema = z.enum(DROID_PROFILES);
const providerReadinessSchema = z.enum(PROVIDER_READINESS);
export const usageWindowSchema = z.enum(['five_hour', 'daily', 'weekly', 'monthly']);
export const usageLimitSchema = z.object({
  window: usageWindowSchema.optional(),
  model: z.string().optional(),
  resetsAt: nonNegInt.optional(),
});

export const contextWindowTokensSchema = z.union([z.literal(200000), z.literal(1000000)]);

const percentSchema = finiteNum.min(0).max(100);

function isCredentialFreeHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function isValidHost(value: string): boolean {
  if (/[/?#@]/.test(value)) return false;
  try {
    return new URL(`https://${value}`).hostname === value;
  } catch {
    return false;
  }
}

export const catalogIconSchema = z.union([
  z.object({ path: z.string().regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\)/) }).strict(),
  z.object({ url: z.string().refine(isCredentialFreeHttpsUrl) }).strict(),
  z.object({ host: nonEmptyStr.refine(isValidHost) }).strict(),
]);

export const modelInfoSchema = z.object({
  id: nonEmptyStr,
  displayName: nonEmptyStr,
  alias: nonEmptyStr.optional(),
  isCustom: z.boolean(),
  supportedReasoningEfforts: z.array(z.string()).optional(),
  supportsFastMode: z.boolean().optional(),
  supportsUltracode: z.boolean().optional(),
  costTier: nonEmptyStr.optional(),
  costSummary: nonEmptyStr.optional(),
  unavailableReason: nonEmptyStr.optional(),
});

export const skillInfoSchema = z.object({
  provider: providerKindSchema,
  kind: z.enum(['skill', 'command', 'app', 'plugin']),
  name: nonEmptyStr,
  description: z.string(),
  displayName: z.string().optional(),
  scope: nonEmptyStr.optional(),
  argumentHint: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  icon: catalogIconSchema.optional(),
  brandColor: z.string().optional(),
  execution: z.enum(['client', 'harness']),
  location: z.enum(['project', 'personal', 'builtin']),
  filePath: nonEmptyStr,
  enabled: z.boolean().optional(),
  userInvocable: z.boolean().optional(),
  version: z.string().optional(),
});

export const providerStatusSchema = z.object({
  provider: providerKindSchema,
  readiness: providerReadinessSchema,
  version: z.string().optional(),
  accountLabel: z.string().optional(),
  message: z.string().optional(),
  defaultModelId: z.string().optional(),
  defaultContextWindowTokens: contextWindowTokensSchema.optional(),
  models: z.array(modelInfoSchema),
  profiles: z.array(droidProfileSchema).optional(),
  items: z.array(skillInfoSchema).optional(),
});

export const usageMeterSchema = z.object({
  id: nonEmptyStr,
  window: usageWindowSchema.optional(),
  model: nonEmptyStr.optional(),
  usedPercent: percentSchema,
  resetsAt: nonNegInt.optional(),
  durationMs: nonNegInt.optional(),
  updatedAt: nonNegInt,
});

export const usageExtraSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('limit_resets'), available: nonNegInt }),
  z.object({ kind: z.literal('extra_usage'), usedPercent: percentSchema.optional() }),
  z.object({ kind: z.literal('extra_balance'), cents: nonNegInt }),
]);

export const providerUsageSchema = z.object({
  provider: providerKindSchema,
  meters: z.array(usageMeterSchema),
  extra: usageExtraSchema.optional(),
  unavailable: z.enum(['no_api_key', 'no_plan_limits']).optional(),
  stale: z.boolean().optional(),
});
