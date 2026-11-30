import assert from 'node:assert/strict';
import test from 'node:test';
import { drain, idleProject, input } from '../testing/projectServiceHarness.js';

const DAY_MS = 86_400_000;

test('work time counts overlapping turns once and idle days not at all', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const { h, main } = await idleProject(t);
  const view = () => h.projects.list()[0];

  t.mock.timers.setTime(1_000);
  const child = await h.projects.spawn(main, input);
  t.mock.timers.setTime(2_000);
  await h.streaming(main, true);
  t.mock.timers.setTime(3_000);
  await h.streaming(main, false);
  // The thread's report wakes the lead, which works on until 6s.
  t.mock.timers.setTime(4_000);
  await h.finish(child.appSessionId, 'Done');
  await drain();
  assert.equal(h.sent.at(-1)?.id, main);
  t.mock.timers.setTime(6_000);
  await h.streaming(main, false);
  await drain();
  assert.equal(view()?.workedMs, 5_000);
  assert.equal(view()?.workingSince, undefined);

  t.mock.timers.setTime(6_000 + DAY_MS);
  await h.streaming(main, true);
  assert.equal(view()?.workingSince, 6_000 + DAY_MS);
  t.mock.timers.setTime(6_500 + DAY_MS);
  await h.streaming(main, false);
  assert.equal(view()?.workedMs, 5_500);
  assert.equal(h.state.saved[0]?.workedMs, 5_500);
});

test('a turn waiting on an approval or a question stops the clock until it is answered', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const { h, main } = await idleProject(t);
  const view = () => h.projects.list()[0];
  const request = {
    appSessionId: main,
    requestId: 'approval',
    kind: 'exec' as const,
    title: 'Run?',
    detail: 'A command',
    canAlwaysAllow: false,
    raw: {},
  };

  await h.streaming(main, true);
  t.mock.timers.setTime(1_000);
  h.state.approvals.set(main, request);
  await h.projects.observe({ type: 'approval.requested', request });
  assert.equal(view()?.workedMs, 1_000);
  assert.equal(view()?.workingSince, undefined);

  t.mock.timers.setTime(1_000 + DAY_MS);
  h.state.approvals.delete(main);
  await h.projects.observe({
    type: 'interaction.cancelled',
    appSessionId: main,
    requestId: 'approval',
  });
  t.mock.timers.setTime(2_000 + DAY_MS);
  await h.ask(main, 'question', 'Which format?', [], true);
  assert.equal(view()?.workedMs, 2_000);

  // Answered in the chat itself, which no event announces; the turn's next event shows it.
  t.mock.timers.setTime(3_000 + DAY_MS);
  h.asking.delete(main);
  await h.projects.observe({
    type: 'event.appended',
    event: {
      id: 'reply',
      appSessionId: main,
      sourceSessionId: main,
      role: 'primary',
      ts: 1,
      kind: 'text',
      text: 'Markdown it is.',
    },
  });
  assert.equal(view()?.workingSince, 3_000 + DAY_MS);
});
