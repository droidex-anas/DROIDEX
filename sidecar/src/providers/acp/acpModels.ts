import type {
  SessionConfigOption,
  SessionConfigSelectOption,
} from '@agentclientprotocol/sdk/unstable';
import type { AcpRuntime, ModelInfo, ReasoningEffort } from '@droidex/protocol';
import { NO_MODEL_ACCESS } from '../../modelCatalog.js';

const ACP_EFFORT_ORDER: readonly ReasoningEffort[] = [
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

export interface AcpEffortMetadata {
  supportedReasoningEfforts: ReasoningEffort[];
  defaultReasoningEffort?: ReasoningEffort;
}

interface AcpModelCatalog {
  models: ModelInfo[];
  defaultModelId?: string;
}

/** One row per value: Copilot lists its "Auto" model twice. */
export function selectOptions(
  option: SessionConfigOption | undefined,
): SessionConfigSelectOption[] {
  if (option?.type !== 'select') return [];
  const entries = option.options.flatMap((entry) => ('group' in entry ? entry.options : [entry]));
  return entries.filter(
    ({ value }, index) => entries.findIndex((entry) => entry.value === value) === index,
  );
}

export function selectValues(option: SessionConfigOption | undefined): string[] {
  return selectOptions(option).map((entry) => entry.value);
}

export function effortValue(
  value: unknown,
  order: readonly ReasoningEffort[] = ACP_EFFORT_ORDER,
): ReasoningEffort | undefined {
  return typeof value === 'string' && (order as readonly string[]).includes(value)
    ? (value as ReasoningEffort)
    : undefined;
}

export function orderedEfforts(
  values: readonly string[],
  order: readonly ReasoningEffort[] = ACP_EFFORT_ORDER,
): ReasoningEffort[] {
  const present = new Set(
    values.flatMap((value) => {
      const effort = effortValue(value, order);
      return effort ? [effort] : [];
    }),
  );
  return order.filter((effort) => present.has(effort));
}

export function effortMetadata(
  effort: SessionConfigOption | undefined,
  order: readonly ReasoningEffort[] = ACP_EFFORT_ORDER,
): AcpEffortMetadata {
  const defaultReasoningEffort = effortValue(effort?.currentValue, order);
  return {
    supportedReasoningEfforts: orderedEfforts(selectValues(effort), order),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
  };
}

// ACP owns the selectable ids and names. The per-model scan only annotates
// those rows; it never adds or copies another model's reasoning metadata.
export function configModelCatalog(
  model: SessionConfigOption | undefined,
  efforts: ReadonlyMap<string, AcpEffortMetadata>,
  access: AcpRuntime['modelAccessMeta'] = null,
): AcpModelCatalog {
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
    const said = access && option._meta?.[access.key];
    if (said != null && said !== access?.usable) row.unavailableReason = NO_MODEL_ACCESS;
    return row;
  });
  return {
    models,
    ...(model.currentValue ? { defaultModelId: model.currentValue } : {}),
  };
}
