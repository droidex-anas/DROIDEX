import type { ModelInfo } from '@droidex/protocol';

/**
 * Whether a chat that asked for Ultracode is on a model that runs it. The
 * request outlives a model that cannot, so it returns with one that can.
 */
export function runsUltracode(
  asked: boolean | undefined,
  model: Pick<ModelInfo, 'supportsUltracode'> | undefined,
): boolean {
  return asked === true && model?.supportsUltracode !== false;
}

/** Why this model cannot run Ultracode, or undefined when it can. */
export function ultracodeBlockedReason(
  model: ModelInfo,
  catalog: readonly ModelInfo[],
): string | undefined {
  if (model.supportsUltracode) return undefined;
  return catalog.some((entry) => entry.supportsUltracode)
    ? `${model.displayName} can’t run it.`
    : 'Turn on workflows in Claude Code, or update it.';
}
