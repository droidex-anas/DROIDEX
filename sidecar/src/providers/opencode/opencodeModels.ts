import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';

const EFFORT_ORDER: readonly ReasoningEffort[] = [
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
];
const EFFORT_SET = new Set<string>(EFFORT_ORDER);

export interface OpenCodeEffortMetadata {
  supportedReasoningEfforts: ReasoningEffort[];
  defaultReasoningEffort?: ReasoningEffort;
}

export interface OpenCodeModelCatalog {
  models: ModelInfo[];
  defaultModelId?: string;
}

export function selectValues(option: SessionConfigOption | undefined): string[] {
  if (option?.type !== 'select') return [];
  return option.options
    .flatMap((entry) => ('group' in entry ? entry.options : [entry]))
    .map((entry) => entry.value);
}

// OpenCode 2.x uses provider-managed values such as `default` and `thinking`
// beside real efforts. Only the efforts DROIDEX can represent leave this boundary.
export function effortMetadata(effort: SessionConfigOption | undefined): OpenCodeEffortMetadata {
  const defaultReasoningEffort = effortValue(effort?.currentValue);
  return {
    supportedReasoningEfforts: orderedEfforts(selectValues(effort)),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
  };
}

// ACP owns the selectable ids and names. The per-model scan only annotates
// those rows; it never adds or copies another model's reasoning metadata.
export function configModelCatalog(
  model: SessionConfigOption | undefined,
  efforts: ReadonlyMap<string, OpenCodeEffortMetadata>,
): OpenCodeModelCatalog {
  if (model?.type !== 'select') return { models: [] };
  const models = selectOptions(model).map((option) => {
    const effort = efforts.get(option.value);
    const row: ModelInfo = {
      id: option.value,
      displayName: option.name,
      isCustom: false,
      supportsFastMode: false,
      isDefault: option.value === model.currentValue,
    };
    if (effort && effort.supportedReasoningEfforts.length > 0)
      row.supportedReasoningEfforts = effort.supportedReasoningEfforts;
    if (effort?.defaultReasoningEffort) row.defaultReasoningEffort = effort.defaultReasoningEffort;
    return row;
  });
  return {
    models,
    ...(model.currentValue ? { defaultModelId: model.currentValue } : {}),
  };
}

function selectOptions(option: SessionConfigOption): { value: string; name: string }[] {
  if (option.type !== 'select') return [];
  return option.options.flatMap((entry) => ('group' in entry ? entry.options : [entry]));
}

function orderedEfforts(values: readonly string[]): ReasoningEffort[] {
  const present = new Set(
    values.flatMap((value) => {
      const effort = effortValue(value);
      return effort ? [effort] : [];
    }),
  );
  return EFFORT_ORDER.filter((effort) => present.has(effort));
}

function effortValue(value: unknown): ReasoningEffort | undefined {
  return typeof value === 'string' && EFFORT_SET.has(value)
    ? (value as ReasoningEffort)
    : undefined;
}
