import type {
  FactoryDefaultSettings,
  ReasoningEffort,
  SessionInteractionMode,
  SessionSummary,
} from '@droidex/protocol';

export function defaultsModeForSummary(summary: SessionSummary): SessionInteractionMode {
  if (summary.interactionMode === 'spec') return 'spec';
  return 'auto';
}

export function modelDefaultForMode(
  mode: SessionInteractionMode,
  defaults: Pick<FactoryDefaultSettings, 'modelId' | 'specModelId'>,
): string | undefined {
  if (mode === 'spec') return defaults.specModelId ?? defaults.modelId;
  return defaults.modelId;
}

export function reasoningDefaultForMode(
  mode: SessionInteractionMode,
  defaults: Pick<FactoryDefaultSettings, 'reasoningEffort' | 'specReasoningEffort'>,
): ReasoningEffort | undefined {
  if (mode === 'spec') return defaults.specReasoningEffort ?? defaults.reasoningEffort;
  return defaults.reasoningEffort;
}
