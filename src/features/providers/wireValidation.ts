import {
  DROID_PROFILES,
  PROVIDER_KINDS,
  PROVIDER_READINESS,
  arr,
  isBool,
  isNonEmptyStr,
  isNonNegInt,
  isRecord,
  isStr,
  isStrArr,
  obj,
  oneOf,
  opt,
  isOptBool,
  isOptNonNegInt,
  isOptStr,
  tagged,
  type UsageExtra,
} from '@droidex/protocol';

const isUsageWindow = oneOf(['five_hour', 'daily', 'weekly', 'monthly'] as const);
const isContextWindow = oneOf([200000, 1000000] as const);
const isPercent = (v: unknown): boolean => typeof v === 'number' && v >= 0 && v <= 100;

export const isProviderKind = oneOf(PROVIDER_KINDS);
export const isDroidProfile = oneOf(DROID_PROFILES);

function credentialFreeHttpsUrl(value: unknown): boolean {
  if (!isStr(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function validHost(value: unknown): boolean {
  if (!isNonEmptyStr(value) || /[/?#@]/.test(value)) return false;
  try {
    return new URL(`https://${value}`).hostname === value;
  } catch {
    return false;
  }
}

function isCatalogIcon(value: unknown): boolean {
  if (!isRecord(value) || Object.keys(value).length !== 1) return false;
  if ('path' in value)
    return isStr(value['path']) && /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(value['path']);
  if ('url' in value) return credentialFreeHttpsUrl(value['url']);
  if ('host' in value) return validHost(value['host']);
  return false;
}

export const isModelInfo = obj({
  id: isNonEmptyStr,
  displayName: isNonEmptyStr,
  isCustom: isBool,
  supportedReasoningEfforts: opt(isStrArr),
  supportsFastMode: isOptBool,
  costTier: opt(isNonEmptyStr),
  costSummary: opt(isNonEmptyStr),
});

export const isSkillInfo = obj({
  provider: isProviderKind,
  kind: oneOf(['skill', 'command', 'app', 'plugin'] as const),
  name: isNonEmptyStr,
  description: isStr,
  displayName: isOptStr,
  scope: opt(isNonEmptyStr),
  argumentHint: isOptStr,
  aliases: opt(isStrArr),
  icon: opt(isCatalogIcon),
  brandColor: isOptStr,
  execution: oneOf(['client', 'harness'] as const),
  location: oneOf(['project', 'personal', 'builtin'] as const),
  filePath: isNonEmptyStr,
  enabled: isOptBool,
  userInvocable: isOptBool,
  version: isOptStr,
});

export const isProviderStatus = obj({
  provider: isProviderKind,
  readiness: oneOf(PROVIDER_READINESS),
  version: isOptStr,
  accountLabel: isOptStr,
  message: isOptStr,
  defaultModelId: isOptStr,
  defaultContextWindowTokens: opt(isContextWindow),
  models: arr(isModelInfo),
  items: opt(arr(isSkillInfo)),
});

const isUsageMeter = obj({
  id: isNonEmptyStr,
  window: opt(isUsageWindow),
  model: opt(isNonEmptyStr),
  usedPercent: isPercent,
  resetsAt: isOptNonNegInt,
  durationMs: isOptNonNegInt,
  updatedAt: isNonNegInt,
});

const isUsageExtra = tagged<'kind', UsageExtra>('kind', {
  limit_resets: (v) => isNonNegInt(v['available']),
  extra_usage: (v) => opt(isPercent)(v['usedPercent']),
  extra_balance: (v) => isNonNegInt(v['cents']),
});

export const isProviderUsage = obj({
  provider: isProviderKind,
  meters: arr(isUsageMeter),
  extra: opt(isUsageExtra),
  unavailable: opt(oneOf(['no_api_key', 'no_plan_limits'] as const)),
  stale: isOptBool,
});
