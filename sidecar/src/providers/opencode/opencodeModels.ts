import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';

const EFFORTS = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'dynamic',
] as const;
const EFFORT_SET = new Set<string>(EFFORTS);

export function selectValues(option: SessionConfigOption | undefined): string[] {
  if (option?.type !== 'select') return [];
  return option.options
    .flatMap((entry) => ('group' in entry ? entry.options : [entry]))
    .map((entry) => entry.value);
}

function selectOptions(option: SessionConfigOption): { value: string; name: string }[] {
  if (option.type !== 'select') return [];
  return option.options.flatMap((entry) => ('group' in entry ? entry.options : [entry]));
}

function reasoningEffort(value: string): ReasoningEffort | undefined {
  return EFFORT_SET.has(value) ? (value as ReasoningEffort) : undefined;
}

export function configModelCatalog(
  model: SessionConfigOption | undefined,
  effort: SessionConfigOption | undefined,
): ModelInfo[] {
  if (model?.type !== 'select') return [];
  const efforts = selectValues(effort).flatMap((value) => {
    const parsed = reasoningEffort(value);
    return parsed ? [parsed] : [];
  });
  const currentEffort =
    typeof effort?.currentValue === 'string' ? reasoningEffort(effort.currentValue) : undefined;
  return selectOptions(model).map((option) => ({
    id: option.value,
    displayName: option.name,
    isCustom: false,
    supportsFastMode: false,
    isDefault: option.value === model.currentValue,
    ...(efforts.length > 0 ? { supportedReasoningEfforts: efforts } : {}),
    ...(currentEffort ? { defaultReasoningEffort: currentEffort } : {}),
  }));
}
