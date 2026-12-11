import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';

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

interface LegacyListState {
  currentModelId?: unknown;
  availableModels?: unknown;
  currentModeId?: unknown;
  availableModes?: unknown;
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
    models?: LegacyListState | null;
    modes?: LegacyListState | null;
  },
  interactionModes: boolean,
): AcpResponseConfig {
  const modern = response.configOptions ?? [];
  const options: SessionConfigOption[] = [];
  const modelState = response.models;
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
  const modeState = response.modes;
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

export interface AcpEffortMetadata {
  supportedReasoningEfforts: ReasoningEffort[];
  defaultReasoningEffort?: ReasoningEffort;
}

export interface AcpModelCatalog {
  models: ModelInfo[];
  defaultModelId?: string;
}

export function selectValues(option: SessionConfigOption | undefined): string[] {
  return selectOptions(option).map((entry) => entry.value);
}

// ACP agents may use provider-managed values such as `default` and `thinking`
// beside real efforts. Only the efforts DROIDEX can represent leave this boundary.
export function effortMetadata(effort: SessionConfigOption | undefined): AcpEffortMetadata {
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

// Cursor publishes its complete model catalog through an extension because
// probing each model would persist CLI preferences. Validate the rows at this
// process boundary before their nested config options drive the catalog.
export function extensionModelCatalog(
  raw: unknown,
  currentModelId: string | undefined,
): AcpModelCatalog {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !Array.isArray((raw as { models?: unknown }).models)
  )
    throw new Error('The ACP model catalog extension returned a malformed response.');
  const models = (raw as { models: unknown[] }).models.map((entry) => {
    if (typeof entry !== 'object' || entry === null)
      throw new Error('The ACP model catalog extension returned a malformed model.');
    const row = entry as { value?: unknown; name?: unknown; configOptions?: unknown };
    if (typeof row.value !== 'string' || !row.value || typeof row.name !== 'string' || !row.name)
      throw new Error('The ACP model catalog extension returned a malformed model.');
    const configOptions = extensionConfigOptions(row.configOptions);
    const effort = effortMetadata(acpConfigOption(configOptions, 'effort'));
    const model: ModelInfo = {
      id: row.value,
      displayName: row.name,
      isCustom: false,
      supportsFastMode: false,
      isDefault: row.value === currentModelId,
    };
    if (effort.supportedReasoningEfforts.length > 0)
      model.supportedReasoningEfforts = effort.supportedReasoningEfforts;
    if (effort.defaultReasoningEffort) model.defaultReasoningEffort = effort.defaultReasoningEffort;
    return model;
  });
  return {
    models,
    ...(currentModelId ? { defaultModelId: currentModelId } : {}),
  };
}

function extensionConfigOptions(raw: unknown): SessionConfigOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const option = entry as {
      type?: unknown;
      id?: unknown;
      name?: unknown;
      category?: unknown;
      currentValue?: unknown;
      options?: unknown;
    };
    if (
      option.type !== 'select' ||
      typeof option.id !== 'string' ||
      typeof option.name !== 'string' ||
      typeof option.currentValue !== 'string'
    )
      return [];
    const options = extensionSelectOptions(option.options);
    if (options.length === 0) return [];
    return [
      {
        type: 'select' as const,
        id: option.id,
        name: option.name,
        ...(typeof option.category === 'string' ? { category: option.category } : {}),
        currentValue: option.currentValue,
        options,
      },
    ];
  });
}

function extensionSelectOptions(raw: unknown): { value: string; name: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): { value: string; name: string }[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const option = entry as { value?: unknown; name?: unknown; options?: unknown };
    if (typeof option.value === 'string' && typeof option.name === 'string')
      return [{ value: option.value, name: option.name }];
    return extensionSelectOptions(option.options);
  });
}

function selectOptions(option: SessionConfigOption | undefined): { value: string; name: string }[] {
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
