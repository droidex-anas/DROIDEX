import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred } from '../testing/deferred.js';
import { childToolHandlers } from './childTools.js';
import { BotDecisions, isForHome } from './decisions.js';
import {
  chat,
  child,
  github,
  interactions,
  noMerge,
  seeded,
  shell,
} from './decisionsTestSupport.js';

test('only a merge into a default branch asks the user, and below medium Home decides on any other', async (t) => {
  for (const [autonomy, command, asks] of [
    ['medium', 'gh pr merge 7 --squash', 'nobody'],
    ['medium', 'gh pr merge 8 --squash', 'the user'],
    ['low', 'gh pr merge 7 --squash', 'Home'],
  ] as const) {
    const { service } = await seeded(t, (intents) => {
      for (const intent of intents) intent.child = { ...child, autonomy };
    });
    const live = interactions();
    live.approvals.set('r1', shell('r1', command));
    const decisions = new BotDecisions(service, live.port, 1, noMerge, github);
    await decisions.approvalRequested(chat, 'r1');
    const label = `${command} at ${autonomy}`;
    assert.deepEqual(live.responses, asks === 'nobody' ? ['r1:proceed_once'] : [], label);
    assert.equal(service.snapshot().decisions.length, asks === 'the user' ? 1 : 0, label);
    assert.equal(isForHome(service.readRecord(), chat, 'r1'), asks === 'Home', label);
  }
});

test('a merge that is withdrawn or paused while its base branch is looked up does not run', async (t) => {
  for (const meanwhile of ['withdrawn', 'paused']) {
    const { service } = await seeded(t);
    const live = interactions();
    live.approvals.set('r1', shell('r1', 'gh pr merge 7'));
    const answer = deferred<void>();
    const decisions = new BotDecisions(service, live.port, 1, noMerge, async (args) => {
      await answer.promise;
      return github(args);
    });
    const asked = decisions.approvalRequested(chat, 'r1');
    if (meanwhile === 'paused') await service.setPaused(true);
    else {
      live.approvals.delete('r1');
      await decisions.requestClosed(chat, 'r1');
    }
    answer.resolve();
    await asked;
    assert.deepEqual(live.responses, [], meanwhile);
    assert.equal(isForHome(service.readRecord(), chat, 'r1'), meanwhile === 'paused', meanwhile);
  }
});

test('a child gets a card only for a command that a gate holds, and it ends with the work', async (t) => {
  const { service } = await seeded(t);
  const decisions = new BotDecisions(service, interactions().port, 1, noMerge, github);
  const { request_gate, report } = childToolHandlers({
    service,
    decisions,
    child,
    requireCurrent: () => undefined,
    checkWorkspace: () => Promise.resolve(),
    requireDispatch: () => undefined,
    wake: () => undefined,
  });
  const ask = (command?: string) =>
    request_gate({ action: 'Ship', command, reason: 'It is green.' }) as Promise<
      Record<string, string>
    >;
  for (const command of ['npm run build', 'gh pr merge 7 --squash'])
    assert.match((await ask(command)).next, /run it yourself now/, command);
  assert.deepEqual(service.snapshot().decisions, []);

  const merging = await ask('gh pr merge 8 --squash');
  await ask();
  assert.equal(service.snapshot().decisions.length, 2);
  await report({ status: 'done', summary: 'Shipped another way.', next: 'Nothing.' });
  assert.deepEqual(service.snapshot().decisions, []);

  const again = await ask('gh pr merge 8 --squash');
  assert.notEqual(again.decisionId, merging.decisionId);
  assert.equal(service.snapshot().decisions.length, 1);
});
