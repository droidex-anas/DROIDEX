import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BotRuntime } from './BotRuntime.js';
import { COALESCE_MS } from './botStore.js';
import { OLD_HOME, home, pass, progressed, toCodex, until, wasHeard } from './homeTestSupport.js';

test('a restart ends the turn under way, and a fresh session carries on from the checkpoint', async (t) => {
  const { service, runtime, turns, calls } = await home(t);
  await runtime.send('Investigate the crash');
  await until(() => turns.length === 1 && wasHeard(service));
  await runtime.restart('restart-1');
  await until(() => turns.length === 2);
  const [old, fresh] = turns;
  assert.equal(old?.segment, OLD_HOME);
  assert.notEqual(fresh?.segment, OLD_HOME);
  assert.match(fresh?.prompt ?? '', /User: Investigate the crash/);
  assert.match(fresh?.prompt ?? '', /The user restarted you/);
  assert.deepEqual(calls.stopped, [OLD_HOME]);

  // The old turn ends once its session closes, and the same request may come again.
  old?.end();
  await runtime.restart('restart-1');
  const record = service.readRecord();
  assert.equal(record.home.busy, true);
  assert.equal(record.home.activeAppSessionId, fresh?.segment);
  assert.equal(record.conversation.filter(({ kind }) => kind === 'notice').length, 1);
});

test('a restart frees Bot from a session that never answers', async (t) => {
  const { service, runtime, host, turns } = await home(t);
  t.mock.method(host, 'deliver', () => {
    progressed();
    return new Promise(() => undefined);
  });
  await runtime.send('Are you there?');
  await until(() => service.readRecord().delivery !== undefined);
  await runtime.restart();
  await until(() => turns.length === 1);
  assert.match(turns[0]?.prompt ?? '', /Are you there\?$/);
  assert.notEqual(turns[0]?.segment, OLD_HOME);
});

test('an idle Bot restarts without a model turn, and not while it moves to other settings', async (t) => {
  const { service, runtime, host, turns, live, update, settled } = await home(t);
  await runtime.restart();
  await until(() => !live.has(OLD_HOME));
  assert.equal(turns.length, 0);
  let giveUp: (opened: boolean) => void = () => undefined;
  t.mock.method(host, 'create', () => new Promise<boolean>((resolve) => (giveUp = resolve)));
  const segment = service.readRecord().home.activeAppSessionId;
  await update(toCodex);
  await assert.rejects(runtime.restart(), /moving/);
  assert.equal(service.readRecord().home.activeAppSessionId, segment);
  giveUp(false);
  await settled();
});

test('a turn that quitting DROIDEX cut short is gone on with at the next start', async (t) => {
  const { service, runtime, host, turns } = await home(t);
  await runtime.send('Investigate the crash');
  await until(() => turns.length === 1 && wasHeard(service));
  runtime.stop();
  turns[0]?.end();
  await runtime.settled();

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const next = new BotRuntime(service, host);
  t.after(() => {
    next.stop();
  });
  await next.start();
  await pass(t, COALESCE_MS);
  await until(() => turns.length === 2);
  assert.match(turns[1]?.prompt ?? '', /DROIDEX closed before your last turn ended/);
});
