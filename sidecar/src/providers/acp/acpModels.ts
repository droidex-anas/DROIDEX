import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';
import { objectValue } from '../../values.js';

export type AcpConfigRole = 'model' | 'effort' | 'mode';

export function acpConfigOption(
  options: readonly SessionConfigOption[],
  role: AcpConfigRole,
): SessionConfigOption | undefined {
  if (role === 'model')
    return options.find((option) => option.id === 'model' || option.category === 'model');
  if (role === 'effort')
    return options.find(
      (option) =>
        option.category === 'thought_level' ||
        option.id === 'effort' ||
        option.id === 'thought_level' ||
        option.id === 'reasoning_effort',
    );
  // Permission and executor selectors sometimes use the broad `mode` category.
  // Only the protocol's conventional id is safe to treat as an interaction mode.
  return options.find((option) => option.id === 'mode');
}

export interface AcpResponseConfig {
  options: SessionConfigOption[];
  legacyModel: boolean;
  legacyMode: boolean;
}

// ACP v1 agents may still answer with the older `models`/`modes` state beside
// or instead of config options. This is the one compatibility boundary where
// both shapes become the current config-option shape. Legacy modes enter only
// for a harness whose descriptor gives them interaction-mode semantics: some
// agents use the same field for permission presets.
export function responseConfigOptions(
  response: {
    configOptions?: SessionConfigOption[] | null;
    models?: unknown;
    modes?: unknown;
  },
  interactionModes: boolean,
): AcpResponseConfig {
  const modern = response.configOptions ?? [];
  const options: SessionConfigOption[] = [];
  const modelState = objectValue(response.models);
  const model =
    modelState && !acpConfigOption(modern, 'model')
      ? legacySelect(
          'model',
          'model',
          'Model',
          modelState.currentModelId,
          modelState.availableModels,
          'modelId',
        )
      : undefined;
  if (model) options.push(model);
  options.push(...modern);
  const modeState = objectValue(response.modes);
  const mode =
    interactionModes && modeState && !acpConfigOption(modern, 'mode')
      ? legacySelect(
          'mode',
          'mode',
          'Mode',
          modeState.currentModeId,
          modeState.availableModes,
          'id',
        )
      : undefined;
  if (mode) options.push(mode);
  return { options, legacyModel: Boolean(model), legacyMode: Boolean(mode) };
}

function legacySelect(
  id: string,
  category: string,
  name: string,
  currentValue: unknown,
  available: unknown,
  valueKey: 'modelId' | 'id',
): SessionConfigOption | undefined {
  if (!Array.isArray(available)) return undefined;
  const values = available.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const value = (entry as Record<string, unknown>)[valueKey];
    if (typeof value !== 'string' || !value) return [];
    const label = (entry as Record<string, unknown>).name;
    return [{ value, name: typeof label === 'string' && label ? label : value }];
  });
  if (values.length === 0) return undefined;
  const current =
    typeof currentValue === 'string' && currentValue ? currentValue : values[0]?.value;
  if (!current) return undefined;
  return { type: 'select', id, category, name, currentValue: current, options: values };
}

// Modern config updates carry only modern options. In a mixed-shape session the
// legacy selectors converted at setup remain the authoritative controls for
// those roles, so preserve them unless the update adds a modern replacement.
export function mergeConfigOptions(
  current: readonly SessionConfigOption[],
  next: readonly SessionConfigOption[],
  legacyRoles: ReadonlySet<'model' | 'mode'>,
): SessionConfigOption[] {
  const preserved = (role: 'model' | 'mode') =>
    legacyRoles.has(role) && !acpConfigOption(next, role)
      ? acpConfigOption(current, role)
      : undefined;
  const model = preserved('model');
  const mode = preserved('mode');
  return [...(model ? [model] : []), ...next, ...(mode ? [mode] : [])];
}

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

export function selectOptions(
  option: SessionConfigOption | undefined,
): { value: string; name: string }[] {
  if (option?.type !== 'select') return [];
  const seen = new Set<string>();
  return option.options
    .flatMap((entry) => ('group' in entry ? entry.options : [entry]))
    .filter((entry) => {
      if (seen.has(entry.value)) return false;
      seen.add(entry.value);
      return true;
    });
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
    return row;
  });
  return {
    models,
    ...(model.currentValue ? { defaultModelId: model.currentValue } : {}),
  };
}
