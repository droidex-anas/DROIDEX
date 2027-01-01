import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';

const REASONING_EFFORTS: Readonly<Record<ReasoningEffort, true>> = {
  off: true,
  none: true,
  minimal: true,
  low: true,
  medium: true,
  high: true,
  xhigh: true,
  max: true,
  ultra: true,
  persistent: true,
  dynamic: true,
};

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === 'string' && Object.hasOwn(REASONING_EFFORTS, value);
}

/** An effort or a voice as a settings list names it. */
export const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** The efforts that change how a chat works, not only how hard it thinks: they take the ultra colour. */
export function hasUltraColor(effort: ReasoningEffort | undefined): boolean {
  return effort === 'ultra' || effort === 'persistent';
}

function turnsReasoningOff(effort: ReasoningEffort): boolean {
  return effort === 'none' || effort === 'off';
}

// Whether a model's harness offers a reasoning effort for it at all. A model
// known to publish none, or only a level that turns reasoning off (Droid's Auto
// lists just "none"), has no control to offer, in the picker or beside the
// model's name. An unknown model (list still loading) keeps the control so it
// does not flicker out and back in.
export function offersReasoningEffort(
  model: Pick<ModelInfo, 'supportedReasoningEfforts'> | undefined,
): boolean {
  return (
    !model || (model.supportedReasoningEfforts ?? []).some((effort) => !turnsReasoningOff(effort))
  );
}

// Callers choose the session or draft effort. An unset session effort stays
// provider-managed; display code must not substitute a global or catalog default.
// A level the model is known not to run is never shown on it; its declared
// default it runs even when it lists no levels. Reasoning turned off is worth
// naming only on a model that could turn it on.
export function resolveReasoningEffortDisplay(
  effort: ReasoningEffort | undefined,
  model: Pick<ModelInfo, 'supportedReasoningEfforts' | 'defaultReasoningEffort'> | undefined,
): ReasoningEffort | undefined {
  if (!model || effort === undefined) return effort;
  if (turnsReasoningOff(effort) && !offersReasoningEffort(model)) return undefined;
  return model.supportedReasoningEfforts?.includes(effort) ||
    model.defaultReasoningEffort === effort
    ? effort
    : undefined;
}

function compatibleReasoningForModel(
  model: ModelInfo | undefined,
  currentReasoning: ReasoningEffort | undefined,
): ReasoningEffort | undefined {
  if (!model || currentReasoning === undefined) return undefined;
  const supported = model.supportedReasoningEfforts;
  if (supported?.length)
    return supported.includes(currentReasoning)
      ? undefined
      : (model.defaultReasoningEffort ?? supported.at(-1));
  if (model.defaultReasoningEffort && currentReasoning !== model.defaultReasoningEffort)
    return model.defaultReasoningEffort;
  return undefined;
}

// A new chat's effort is one setting shared by every harness, so the harness
// it is shown on may not offer it (Ultra picked on Codex, then Droid chosen).
// Read it through the model it would run on: an effort that model cannot run
// becomes the one it can, and the pick stands for the harness that offers it.
export function draftEffortFor(
  model: ModelInfo | undefined,
  effort: ReasoningEffort | undefined,
): ReasoningEffort | undefined {
  return compatibleReasoningForModel(model, effort) ?? effort;
}

// The effort a model switch carries: a level the new model can run, null when
// it offers no level and one is set (so the previous model's does not follow
// it), undefined when the current one stands.
export function reasoningForModelSwitch(
  model: ModelInfo | undefined,
  currentReasoning: ReasoningEffort | undefined,
): ReasoningEffort | null | undefined {
  const compatible = compatibleReasoningForModel(model, currentReasoning);
  if (compatible !== undefined) return compatible;
  const offersNone =
    model && !model.supportedReasoningEfforts?.length && !model.defaultReasoningEffort;
  return offersNone && currentReasoning !== undefined ? null : undefined;
}

// The saved effort a default keeps after its model changes: snapped to what the
// new model runs, cleared when it runs none, otherwise unchanged.
export function reasoningAfterModelSwitch(
  model: ModelInfo | undefined,
  currentReasoning: ReasoningEffort | undefined,
): ReasoningEffort | undefined {
  const next = reasoningForModelSwitch(model, currentReasoning);
  if (next === null) return undefined;
  return next ?? currentReasoning;
}
