import assert from 'node:assert/strict';
import test from 'node:test';

import { buildReplayPlan, mulberry32, resolveScenario } from './scenario.js';

test('a seed fully determines the plan, and a different seed changes it', () => {
  const spec = resolveScenario('streaming');
  assert.deepEqual(buildReplayPlan(spec), buildReplayPlan(spec));
  assert.notDeepEqual(
    buildReplayPlan(resolveScenario('streaming', { seed: 1 })),
    buildReplayPlan(resolveScenario('streaming', { seed: 2 })),
  );

  const firstRandom = mulberry32(99);
  const secondRandom = mulberry32(99);
  const first = Array.from({ length: 5 }, () => firstRandom());
  const second = Array.from({ length: 5 }, () => secondRandom());
  assert.deepEqual(first, second);
  assert.equal(new Set(first).size, first.length, 'the generator must advance between draws');
  assert.ok(first.every((value) => value >= 0 && value < 1));
});

test('a plan matches its scenario parameters and schedules each turn in time order', () => {
  for (const name of ['smoke', 'multi-agent']) {
    const spec = resolveScenario(name);
    const plan = buildReplayPlan(spec);

    assert.equal(plan.turns.length, spec.sessions * spec.turnsPerSession, name);
    const steps = plan.turns.flatMap((turn) => turn.steps);
    const deltas = steps.filter((step) => String(step.event.type).endsWith('_text_delta'));
    const markers = steps.filter((step) => step.marker !== null);
    assert.equal(deltas.length, spec.sessions * spec.turnsPerSession * spec.deltasPerTurn, name);
    assert.ok(markers.length > 0, name);
    assert.ok(
      markers.every(
        (step) => step.marker?.startsWith('call:') || step.marker?.startsWith('result:'),
      ),
    );
    for (const turn of plan.turns) {
      for (const [index, step] of turn.steps.entries())
        assert.ok(index === 0 || step.atMs >= (turn.steps[index - 1]?.atMs ?? 0), name);
    }
  }
});
