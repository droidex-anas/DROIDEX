import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';

// Codex lists its persistent mode among a model's reasoning efforts. It takes
// the place of a level instead of sitting above the highest one, so DROIDEX
// shows it as a switch and leaves it off every scale of levels.

export function offersPersistentMode(model: ModelInfo | undefined): boolean {
  return model?.supportedReasoningEfforts?.includes('persistent') ?? false;
}

export function effortScale(efforts: readonly ReasoningEffort[]): ReasoningEffort[] {
  return efforts.filter((effort) => effort !== 'persistent');
}

// The level a chat, or a harness's new chats, ran at before persistent mode
// replaced it. Kept for this run of the app only; without one, turning the mode
// off goes to the model's default.
const replacedLevels = new Map<string, ReasoningEffort>();

export function rememberReplacedLevel(scope: string, level: ReasoningEffort): void {
  replacedLevels.set(scope, level);
}

/** The level turning persistent mode off returns to: the first remembered one the model runs. */
export function replacedLevel(
  scopes: readonly string[],
  model: ModelInfo | undefined,
): ReasoningEffort | undefined {
  for (const scope of scopes) {
    const level = replacedLevels.get(scope);
    if (level && model?.supportedReasoningEfforts?.includes(level)) return level;
  }
  return model?.defaultReasoningEffort;
}
