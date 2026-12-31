import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';

/** Shown for a model whose harness only says the account cannot run it. */
export const NO_MODEL_ACCESS = 'Not available on your account';

type ModelRecord = Record<string, unknown>;

export function mergeModelCatalog(sdkModels: (ModelRecord | ModelInfo)[]): ModelInfo[] {
  const merged = new Map<string, ModelInfo>();
  const add = (model: ModelInfo) => {
    if (!model.id) return;
    const previous = merged.get(model.id);
    merged.set(
      model.id,
      previous ? { ...model, ...previous, isCustom: previous.isCustom || model.isCustom } : model,
    );
  };

  sdkModels.map(fromSdkModel).forEach(add);

  return [...merged.values()].sort((a, b) => {
    if (a.isCustom !== b.isCustom) return a.isCustom ? 1 : -1;
    return a.displayName.localeCompare(b.displayName);
  });
}

function fromSdkModel(model: ModelRecord | ModelInfo): ModelInfo {
  const raw = model as ModelRecord;
  const id = stringValue(raw.id) ?? stringValue(raw.modelId) ?? stringValue(raw.model) ?? '';
  return {
    id,
    displayName: stringValue(raw.displayName) ?? stringValue(raw.shortDisplayName) ?? id,
    provider: stringValue(raw.modelProvider) ?? stringValue(raw.provider),
    isCustom: Boolean(raw.isCustom) || id.startsWith('custom:'),
    isDefault: Boolean(raw.isDefault),
    maxContextTokens: numberValue(raw.maxContextLimit) ?? numberValue(raw.maxContextTokens),
    supportedReasoningEfforts: reasoningArray(raw.supportedReasoningEfforts),
    defaultReasoningEffort: reasoningValue(raw.defaultReasoningEffort),
    unavailableReason:
      raw.disabled === true
        ? (stringValue(raw.disabledReason) ?? NO_MODEL_ACCESS)
        : stringValue(raw.unavailableReason),
  };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  const number = Number(value ?? 0) || 0;
  return number > 0 ? number : undefined;
}

function reasoningArray(value: unknown): ReasoningEffort[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const efforts = value.map(reasoningValue).filter(Boolean) as ReasoningEffort[];
  return efforts.length > 0 ? efforts : undefined;
}

export function reasoningValue(value: unknown): ReasoningEffort | undefined {
  if (
    value === 'off' ||
    value === 'none' ||
    value === 'minimal' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max' ||
    value === 'ultra' ||
    value === 'persistent' ||
    value === 'dynamic'
  ) {
    return value;
  }
  return undefined;
}

/**
 * Guards an automation's model selection. Custom and BYOK models are absent
 * from the CLI catalog, so an unknown id stays valid and a reasoning level is
 * rejected only when the catalog actually declares the supported levels.
 */
export function assertAutomationSelectionSupported(
  modelId: string,
  reasoningEffort: ReasoningEffort,
  models: ModelInfo[],
): void {
  if (!modelId.trim()) throw new Error('Choose a model for this automation.');
  const model = models.find((candidate) => candidate.id === modelId);
  if (model?.unavailableReason)
    throw new Error(`${model.displayName} cannot run: ${model.unavailableReason}.`);
  const supported = model?.supportedReasoningEfforts;
  if (model && supported?.length && !supported.includes(reasoningEffort)) {
    throw new Error(
      `${model.displayName} does not support ${reasoningEffort} reasoning. Pick one of: ${supported.join(', ')}.`,
    );
  }
}
