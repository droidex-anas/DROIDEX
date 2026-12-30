import assert from 'node:assert/strict';
import test from 'node:test';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import { botToolSet } from './botMcpServer.js';
import { BotDecisions } from './decisions.js';
import { interactions, noMerge, seeded, shell } from './decisionsTestSupport.js';

test("Home's gated step is the user's card, which lets it run once, ends with the turn that asked and never holds that turn for long", async (t) => {
  const { service } = await seeded(t);
  const home = '22222222-2222-4222-8222-222222222222';
  const login = { provider: 'claude' as const };
  await service.startHomeSegment(
    { appSessionId: home, login, botTools: botToolSet('home'), startedAt: 1 },
    { login, modelId: 'opus' },
  );
  await service.placeHome('/bot-home/scout');
  let recorded = Promise.resolve();
  const h = createInteractionsHarness({
    requestOpened: (id, requestId) => {
      recorded = decisions.approvalRequested(id, requestId);
    },
    requestClosed: (id, requestId) => {
      recorded = decisions.requestClosed(id, requestId);
    },
  });
  h.addLiveSession(home).summary.botTools = botToolSet('home');
  const decisions = new BotDecisions(
    service,
    {
      ...interactions().port,
      pendingApprovals: (id) => h.interactions.pendingApprovals(id),
      respondToApproval: (...answer) => h.interactions.respondToApproval(...answer),
    },
    1,
    noMerge,
  );
  h.interactions.allowBotStep = (...asked) => decisions.allowStep(...asked);
  const { requestApproval } = h.interactions.interactionsFor({ id: home });
  const run = (id: string, command: string) =>
    requestApproval(shell(id, command, '/bot-home/scout'));

  assert.equal(await run('r1', 'npm install && npm test'), 'proceed_once');
  assert.deepEqual(service.snapshot().decisions, []);

  const publishing = run('r2', 'git push origin HEAD:main');
  await recorded;
  const [card] = service.snapshot().decisions;
  assert.deepEqual([card.gate, card.commitmentId], ['merge-to-main', undefined]);
  await decisions.settle(card.id, card.revision, { kind: 'approve' }, 'e1');
  assert.equal(await publishing, 'proceed_once');

  const again = run('r3', 'git push origin HEAD:main');
  await recorded;
  assert.equal(service.snapshot().decisions.length, 1);
  h.interactions.cancelPending(home);
  assert.equal(await again, 'cancel');
  await recorded;
  assert.deepEqual(service.snapshot().decisions, []);

  // Home hears nobody while its step waits, so it goes on. The card stays, for a yes later.
  h.interactions.consumeBotGrant = (...asked) => decisions.consumeGrant(...asked);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const unanswered = run('r4', 'git push origin HEAD:main');
  await recorded;
  t.mock.timers.tick(2 * 60_000);
  assert.equal(await unanswered, 'refuse');
  assert.match(service.readRecord().inbox.at(-1)?.text ?? '', /has not answered.*no refusal/);
  const anew = run('r5', 'git push origin HEAD:main');
  await recorded;
  t.mock.timers.tick(2 * 60_000);
  assert.equal(await anew, 'refuse');
  const [left, ...more] = service.snapshot().decisions;
  assert.deepEqual([left.state, left.awaitsUser, more.length], ['stale', true, 0]);
  await decisions.settle(left.id, left.revision, { kind: 'approve' }, 'e2');
  assert.match(
    service.readRecord().inbox.at(-1)?.text ?? '',
    /Run exactly `git push origin HEAD:main` now/,
  );
  assert.equal(await run('r6', 'git push origin HEAD:main'), 'proceed_once');
  const once = run('r7', 'git push origin HEAD:main');
  await recorded;
  assert.equal(service.snapshot().decisions.length, 1, 'the yes was for one time');
  await decisions.freeHome();
  assert.equal(await once, 'refuse', 'the user wrote, and Home hears them now');
  assert.match(service.readRecord().inbox.at(-1)?.text ?? '', /user is here/);

  // Paused, Home would not hear of a yes to a step it went on without.
  await service.setPaused(true);
  const [late] = service.snapshot().decisions;
  await assert.rejects(
    decisions.settle(late.id, late.revision, { kind: 'approve' }, 'e3'),
    /Resume it, then approve/,
  );

  // Another chat takes Home's place, and nobody could act on a yes to the old one's step.
  await service.restartHome(
    'restart',
    () => ({
      appSessionId: '33333333-3333-4333-8333-333333333333',
      login,
      botTools: botToolSet('home'),
      startedAt: 2,
    }),
    () => true,
  );
  assert.deepEqual(service.snapshot().decisions, []);
  const { inbox } = service.readRecord();
  assert.ok(inbox.some(({ text }) => text.includes('was withdrawn from the user')));
});
