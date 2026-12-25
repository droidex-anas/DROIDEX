import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { fastForward } from '../testing/fastForward.js';
import { plan, toolCaller } from '../testing/leadToolFixture.js';
import { projectRuntime } from '../testing/projectRuntimeFixture.js';
import { PROJECT_MCP_SERVER_NAME } from './projectMcpPolicy.js';

test('a wake meant for a lead replaced mid-delivery goes to its replacement, not the old chat', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const first = new FakeFactorySession('lead', {}, h.calls);
  const second = new FakeFactorySession('lead-2', {}, h.calls);
  h.runtime.createQueue.push(first, second);
  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  historyLoaded.resolve();
  await runtime.start();
  await fastForward(t, first.waitForPrompts(1));
  const replaced = projects.find(id)?.lead.appSessionId;
  const server = served.get('lead')?.server;
  assert.ok(server);
  await toolCaller(server)('update_plan', plan);

  const deliver = h.manager.lifecycle.deliverScheduled.bind(h.manager.lifecycle);
  const handoff = t.mock.method(
    h.manager.lifecycle,
    'deliverScheduled',
    async (...args: Parameters<typeof deliver>) => {
      // The user picks another lead while the old one is still taking the wake.
      if (handoff.mock.callCount() === 0)
        await projects.setLead(id, { provider: 'droid', modelId: 'other-model' });
      return deliver(...args);
    },
  );
  await projects.queueWake(id, { kind: 'message', text: 'Also the changelog' });
  await fastForward(t, second.waitForPrompts(1));
  assert.match(second.prompts[0] ?? '', /Also the changelog/);
  for (const path of ['LEAD.md', 'TEAM.md', 'PLAN.md'])
    assert.ok(second.prompts[0].includes(`${path}\n`), path);
  assert.ok(second.prompts[0].includes(plan.tasks[0].title));
  assert.equal(first.prompts.length, 1);
  assert.notEqual(projects.find(id)?.lead.appSessionId, replaced);
  // The replaced lead's tools no longer work, so its turn is stopped.
  assert.ok(h.calls.some((call) => call.method === 'interrupt' && call.args[0] === 'lead'));
});

test("another model on the lead's harness carries on in the lead's chat", async (t) => {
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  historyLoaded.resolve();
  await runtime.start();
  await fastForward(t, lead.waitForPrompts(1));
  const chat = projects.find(id)?.lead.appSessionId;
  assert.ok(chat);

  await runtime.setLead(id, { provider: 'droid', modelId: 'other-model' });
  assert.deepEqual(projects.find(id)?.lead, {
    provider: 'droid',
    modelId: 'other-model',
    appSessionId: chat,
  });
  assert.equal(h.manager.sessionSummary(chat)?.modelId, 'other-model');
  await projects.queueWake(id, { kind: 'message', text: 'Also the changelog' });
  await fastForward(t, lead.waitForPrompts(2));
  assert.match(lead.prompts[1] ?? '', /Also the changelog/);
  assert.equal(h.runtime.createCalls.length, 1);
});

test("a lead from a new chat takes over at once, from the Project's files", async (t) => {
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  const first = new FakeFactorySession('lead', {}, h.calls);
  const second = new FakeFactorySession('lead-2', {}, h.calls);
  h.runtime.createQueue.push(first, second);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const working = first.deferNextStream();
  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  historyLoaded.resolve();
  await runtime.start();
  await fastForward(t, first.waitForPrompts(1));
  const chat = projects.find(id)?.lead.appSessionId;
  assert.ok(chat);
  // The chat's list of waiting messages shortens one this long; the new lead still gets all of it.
  const long = `${'log line\n'.repeat(1_500)}Also the changelog`;
  for (const text of [long, 'And the documentation'])
    await h.handle({ type: 'session.send', appSessionId: chat, text, steerId: text });

  // As runtime.setLead hands another harness over; no other wake comes.
  await projects.setLead(id, { provider: 'droid', modelId: 'other-model' });
  working.resolve();
  await fastForward(t, second.waitForPrompts(1));
  // What the user typed while the old lead worked reaches the new one, once and in order.
  assert.deepEqual(second.prompts.join().match(/Also the changelog|And the documentation/g), [
    'Also the changelog',
    'And the documentation',
  ]);
  assert.ok(second.prompts.join().includes(long));
  assert.equal(first.prompts.length, 1);
  assert.match(second.prompts[0] ?? '', /You are the Project's lead now: the user moved the lead/);
  assert.ok(second.prompts[0].includes('LEAD.md\n'));
  assert.equal(projects.find(id)?.earlierLeads?.at(-1)?.appSessionId, chat);
  assert.notEqual(projects.find(id)?.lead.appSessionId, chat);
});

test('the first wake starts the lead with it as its first prompt, and later wakes reuse the chat', async (t) => {
  const { h, runtime, projects, id, historyLoaded, problems, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    // Changes run in order, so this lands after any save the queue began.
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  const starting = runtime.start();
  // A due wake waits for history: before it loads, a lead that exists looks missing.
  await h.waitForIdle();
  assert.equal(h.runtime.createCalls.length, 0);
  historyLoaded.resolve();
  await starting;

  await fastForward(t, lead.waitForPrompts(1));
  t.mock.timers.reset();
  assert.match(lead.prompts[0] ?? '', /Ship it/);
  const leadId = projects.find(id)?.lead.appSessionId;
  assert.ok(leadId);
  assert.equal(h.manager.sessionSummary(leadId)?.autonomy, 'high');
  assert.equal(h.manager.sessionSummary(leadId)?.projectTools, 'lead-6');
  assert.deepEqual(served.get('lead')?.caller, { projectId: id, role: 'lead' });

  const [project] = h.runtime.createCalls[0]?.mcpServers ?? [];
  assert.ok(project && 'type' in project && project.type === 'http');
  assert.equal(project.name, PROJECT_MCP_SERVER_NAME);
  assert.equal((await fetch(project.url, { method: 'POST' })).status, 401);
  const headers = Object.fromEntries(project.headers.map(({ name, value }) => [name, value]));
  const client = new Client({ name: 'project-runtime-test', version: '1' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(project.url), { requestInit: { headers } }),
    );
    assert.ok((await client.listTools()).tools.some(({ name }) => name === 'list_agents'));
  } finally {
    await client.close();
  }

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  await projects.queueWake(id, { kind: 'message', text: 'Also the changelog' });
  await fastForward(t, lead.waitForPrompts(2));
  t.mock.timers.reset();
  assert.match(lead.prompts[1] ?? '', /Also the changelog/);
  await h.waitForIdle();
  const running = lead.deferNextStream();
  const sent = h.handle({
    type: 'session.send',
    appSessionId: leadId,
    text: 'And the documentation',
  });
  await lead.waitForPrompts(3);
  await h.handle({ type: 'session.send', appSessionId: leadId, text: 'Discard this' });
  await h.handle({ type: 'session.interrupt', appSessionId: leadId });
  running.resolve();
  await sent;
  await h.waitForIdle();
  assert.equal(lead.prompts.length, 3);
  assert.equal(h.runtime.createCalls.length, 1);
  assert.deepEqual(problems, []);
});

test('a lead switched away and back ahead of a queued bind retires the stale chat', async (t) => {
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  historyLoaded.resolve();
  await runtime.start();
  const stale = new FakeFactorySession('stale', {}, h.calls);
  h.runtime.createQueue.push(stale);
  const bind = projects.bindLead.bind(projects);
  let chat: string | undefined;
  t.mock.method(projects, 'bindLead', async (...args: Parameters<typeof bind>) => {
    chat = args[1];
    await Promise.all([
      projects.setLead(id, { provider: 'claude' }),
      projects.setLead(id, { provider: 'droid' }),
      bind(...args),
    ]);
  });
  assert.deepEqual(await runtime.deliver(id, 'Start', () => true), { status: 'cancelled' });
  assert.ok(chat);
  assert.equal(projects.leadRecord(id).lead.appSessionId, undefined);
  assert.equal(h.manager.sessionSummary(chat), undefined);
  assert.deepEqual(stale.prompts, []);
});

test('withdrawing a wake during the lead write leaves memory and disk unbound', async (t) => {
  const { h, runtime, projects, id } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  let current = true;
  const store = projects['store'];
  const save = store.save.bind(store);
  t.mock.method(store, 'save', (...args: Parameters<typeof save>) => {
    const writing = save(...args);
    current = false;
    return writing;
  });
  await assert.rejects(
    projects.bindLead(id, 'withdrawn', projects.leadRecord(id).lead, () => current),
    /wake was withdrawn/,
  );
  assert.equal(projects.leadRecord(id).lead.appSessionId, undefined);
  assert.equal((await store.load())[0].lead.appSessionId, undefined);
});

test('switching an unbound lead away and back cancels the original catalog lookup', async (t) => {
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  historyLoaded.resolve();
  await runtime.start();
  await projects.setLead(id, { provider: 'claude' });
  t.mock.method(h.manager.chatLaunches, 'catalog', async () => {
    await projects.setLead(id, { provider: 'droid' });
    await projects.setLead(id, { provider: 'claude' });
    return [];
  });
  const open = t.mock.method(h.manager.chatLaunches, 'open', async () => null);
  assert.deepEqual(await runtime.deliver(id, 'Start', () => true), { status: 'cancelled' });
  assert.equal(open.mock.callCount(), 0);
});

test('a second unbound lead selection withdraws a wake awaiting its model catalog', async (t) => {
  const { h, runtime, projects, id } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await projects.setLead(id, { provider: 'claude' });
  t.mock.method(h.manager.chatLaunches, 'catalog', async () => {
    await projects.setLead(id, { provider: 'claude', modelId: 'claude-haiku-5-5' });
    return [];
  });
  assert.deepEqual(await runtime.deliver(id, 'Start', () => true), { status: 'cancelled' });
  assert.equal(h.runtime.createCalls.length, 0);
  t.mock.method(h.manager.chatLaunches, 'open', async () => {
    await projects.setLead(id, { provider: 'droid', modelId: 'claude-haiku-5-5' });
    throw new Error('Launch withdrawn before binding');
  });
  assert.deepEqual(await runtime.deliver(id, 'Retry', () => true), { status: 'cancelled' });
});

test('rescue and an unspecified lead use the cheapest model instead of the catalog default', async (t) => {
  const { h, runtime, id } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const models = ['high', 'medium', 'low', 'included'].map((costTier) => ({
    id: costTier,
    costTier,
    displayName: costTier,
    isCustom: false,
  }));
  t.mock.method(h.manager.chatLaunches, 'catalog', async () => [
    { provider: 'droid', readiness: 'ready', defaultModelId: 'high', models },
  ]);
  assert.equal((await runtime['rescueHarness']())?.model, 'included');
  const open = t.mock.method(
    h.manager.chatLaunches,
    'open',
    async (input: Parameters<typeof h.manager.chatLaunches.open>[0]) => {
      assert.equal(input.modelId, 'included');
      return null;
    },
  );
  await runtime.deliver(id, 'Start', () => true);
  assert.equal(open.mock.callCount(), 1);
  models.splice(
    0,
    models.length,
    ...['claude-haiku-4-5', 'claude-haiku-5-5'].map((id) => ({
      id,
      displayName: id,
      costTier: 'low',
      isCustom: false,
    })),
  );
  assert.equal((await runtime['rescueHarness']())?.model, 'claude-haiku-5-5');
});
