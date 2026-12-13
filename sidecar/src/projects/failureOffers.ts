import type { ProviderKind } from '@droidex/protocol';

import { MAX_WAKE_MINUTES, projectHarnessNames as names } from './ProjectService.js';
import { localTime } from './projectTools.js';
import type { rankHarnesses } from './routing.js';
import type { FailureChoice } from './types.js';

type Ranked = ReturnType<typeof rankHarnesses>['options'][number];

/** A failure item's one-tap options and what each does: up to four harnesses, the wait, then keeping it paused. */
export function failureOffer(
  harnesses: readonly { label: string; choice: FailureChoice }[],
  reset?: { harness: ProviderKind; at: number },
) {
  const wait =
    reset && reset.at <= Date.now() + MAX_WAKE_MINUTES * 60_000
      ? [
          {
            label: `Wait for ${names[reset.harness]} at ${localTime(reset.at)}`,
            choice: { kind: 'wait' as const, at: reset.at + 60_000 },
          },
        ]
      : [];
  const offered = [
    ...harnesses.slice(0, 4),
    ...wait,
    { label: 'Keep it paused', choice: { kind: 'keep-paused' as const } },
  ];
  return {
    options: offered.map(({ label }) => label),
    choices: offered.map(({ choice }) => choice),
  };
}

/** Ranked harnesses a paused task can move to, leaving out the one it is on. */
export function moveChoices(ranked: readonly Ranked[], from: ProviderKind) {
  return ranked
    .filter(({ harness }) => harness !== from)
    .map(({ harness, model, profile, reason }) => ({
      label: reason,
      choice: {
        kind: 'move' as const,
        harness,
        model,
        ...(profile && profile !== 'main' && { profile }),
      },
    }));
}
