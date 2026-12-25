import type { ProjectPlan, ProviderKind } from '@droidex/protocol';

import { MAX_WAKE_MINUTES, reviewConflict } from './ProjectService.js';
import { localTime } from './projectTools.js';
import type { rankHarnesses } from './routing.js';
import type { FailureChoice, ProjectTask } from './types.js';
import { harnessNames as names } from '../providers/harnessNames.js';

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

/** Ranked harnesses a paused worker can move to: not the one it is on, nor one that would review its own build. */
export function moveChoices(
  ranked: readonly Ranked[],
  from: ProviderKind,
  review: {
    tasks: readonly ProjectTask[];
    plan: ProjectPlan;
    spec: ProjectPlan['tasks'][number];
    label: string;
  },
) {
  const { tasks, plan, spec, label } = review;
  return ranked
    .filter(
      ({ harness }) => harness !== from && !reviewConflict(tasks, plan, spec, { label, harness }),
    )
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
