import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { PermissionOutcome, SimulatorRequest, SimulatorRun } from '@droidex/protocol';
import { SimulatorPermissions } from './simulatorPermissions.js';
import { SimulatorTools } from './simulatorTools.js';

async function setUp(t: TestContext, answer: PermissionOutcome) {
  const folder = await mkdtemp(join(tmpdir(), 'simulator-tools-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const asked: SimulatorRequest['action'][] = [];
  const main: { run?: SimulatorRun } = {};
  const tools = new SimulatorTools({
    ask: (appSessionId, { action }) => {
      asked.push(action);
      return Promise.resolve({
        ok: true,
        state: { appSessionId, phase: 'live', input: 'ok', agentOpened: 0 },
        ...main,
      });
    },
    permissions: new SimulatorPermissions(join(folder, 'folders.json')),
    chat: () => ({ folder, autonomy: 'medium', mode: 'auto' }),
    interactionsFor: () => ({
      requestApproval: () => Promise.resolve(answer),
      requestQuestion: () => Promise.reject(new Error('Not asked here.')),
      isActive: () => true,
      cancelPending: () => undefined,
    }),
    workingChats: () => [],
    allowed: () => undefined,
  });
  return { tools, asked, main };
}

test('waiting needs no yes, but with nothing to wait for a run does', async (t) => {
  const { tools, asked, main } = await setUp(t, 'refuse');
  main.run = { state: 'building', scheme: 'App', seconds: 45 };
  assert.match(String(await tools.run('chat', { wait: true })), /Still building/);
  main.run = undefined;
  assert.match(String(await tools.run('chat', { wait: true })), /did not allow/);
  assert.deepEqual(asked, ['wait', 'wait']);
});

test('a stopped turn starts nothing more', async (t) => {
  const { tools, asked } = await setUp(t, 'proceed_always');
  for (const wait of [false, true]) {
    const running = tools.run('chat', { wait });
    tools.stopRun('chat');
    await assert.rejects(running, /stopped/);
  }
  assert.deepEqual(asked, ['wait', 'stop']);
});

test("a late answer to a stopped run leaves the next one's build to a Stop", async (t) => {
  const { tools, asked, main } = await setUp(t, 'proceed_always');
  main.run = { state: 'building', scheme: 'App', seconds: 45 };
  await tools.run('chat', {});
  main.run = { state: 'cancelled' };
  const late = tools.run('chat', { wait: true });
  tools.stopRun('chat');
  main.run = { state: 'building', scheme: 'App', seconds: 1 };
  const next = tools.run('chat', {});
  await assert.rejects(late, /stopped/);
  await next;
  tools.stopRun('chat');
  assert.equal(asked.filter((action) => action === 'stop').length, 2);
});
