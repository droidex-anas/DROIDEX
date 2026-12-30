import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred } from '../testing/deferred.js';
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
