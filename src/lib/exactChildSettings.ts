import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';
import type { VisibleSessionTarget } from './childSessions';
import { compatibleReasoningForModel } from './reasoningEffort';

type ExactChildRole = 'worker' | 'validator';
export type ExactChildSettingsReadiness = 'opening' | 'ready' | 'failed';

export interface ExactChildSettingsTarget {
  parentAppSessionId: string;
  childSessionId: string;
  role: ExactChildRole;
  label: string;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  readiness: ExactChildSettingsReadiness;
}

export interface ChildSettingsUpdate {
  parentAppSessionId: string;
  childSessionId: string;
  modelId: string | null;
  reasoningEffort?: ReasoningEffort;
}

export function childSettingsReadinessLabel(readiness: ExactChildSettingsReadiness): string {
  if (readiness === 'ready') return 'Ready';
  if (readiness === 'opening') return 'Opening child…';
  return 'Child unavailable';
}

export function buildVisibleChildSettingsTarget(
  target: VisibleSessionTarget,
  label: string,
): ExactChildSettingsTarget | undefined {
  if (target.kind !== 'child') return undefined;
  return {
    parentAppSessionId: target.parentAppSessionId,
    childSessionId: target.childSessionId,
    role: target.child.role,
    label,
    modelId: target.child.modelId,
    reasoningEffort: target.child.reasoningEffort,
    readiness: target.settingsReadiness,
  };
}

export function planChildModelUpdate(
  target: ExactChildSettingsTarget,
  modelId: string | undefined,
  currentReasoning: ReasoningEffort | undefined,
  models: readonly ModelInfo[],
): ChildSettingsUpdate | undefined {
  if (target.readiness !== 'ready') return undefined;
  const next = modelId ? models.find((model) => model.id === modelId) : undefined;
  const compatibleReasoning = compatibleReasoningForModel(next, currentReasoning);
  return {
    parentAppSessionId: target.parentAppSessionId,
    childSessionId: target.childSessionId,
    modelId: modelId ?? null,
    ...(compatibleReasoning === undefined ? {} : { reasoningEffort: compatibleReasoning }),
  };
}
