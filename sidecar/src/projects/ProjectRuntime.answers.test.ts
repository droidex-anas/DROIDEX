import assert from 'node:assert/strict';
import test from 'node:test';
import type { PermissionOutcome, ServerEvent } from '@droidex/protocol';

import { readSessionNotices } from '../sessionNotices.js';
import { runningWorker } from '../testing/projectRuntimeFixture.js';
import { createProjectCommandHandler } from './bridge.js';

/** A running worker whose harness asks to run commands, as a native approval. */
async function askingWorker(t: test.TestContext) {
  const context = await runningWorker(t);
  const { h, appSessionId } = context;
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const ask = (requestId: string, command: string, canAlwaysAllow = false) =>
    interactions.requestApproval({
      request: {
        appSessionId,
        requestId,
        kind: 'exec',
        title: 'Run',
        detail: command,
        raw: { command },
        canAlwaysAllow,
      },
      confirmationType: 'exec',
      signature: `exec:${command}`,
    });
  const respond = (requestId: string, outcome: PermissionOutcome) =>
    h.handle({ type: 'approval.respond', appSessionId, requestId, outcome });
  return { ...context, ask, respond };
}

// Gated, so it waits for the user.
const outsideDelete = { changes: [{ path: '/outside/example.ts', kind: { type: 'delete' } }] };

/** A worker its Project stopped, whose chat the user goes on answering. */
async function stoppedWorker(t: test.TestContext) {
  const context = await askingWorker(t);
  await context.projects.releaseWorker(context.id, 'W1', 'stopped');
  return context;
}

test('the lead can replay which native action each answer covered', async (t) => {
  const { h, id, projects, ask, respond, flush, appSessionId } = await stoppedWorker(t);
  const lead = projects.leadRecord(id).lead.appSessionId;
  assert.ok(lead);
  for (const [command, outcome] of [
    ['npm publish', 'proceed_once'],
    ['vercel --prod', 'refuse'],
  ] as const) {
    const pending = ask(command, command);
    await flush();
    await respond(command, outcome);
    assert.equal(await pending, outcome);
  }
  const patch = h.manager['interactions'].interactionsFor({ id: appSessionId }).requestApproval({
    request: {
      appSessionId,
      requestId: 'patch',
      kind: 'apply_patch',
      title: 'Apply patch',
      detail: ' ',
      diff: '--- a.ts\n+++ b.ts',
      raw: outsideDelete,
      canAlwaysAllow: false,
    },
    confirmationType: 'apply_patch',
  });
  await flush();
  await respond('patch', 'refuse');
  assert.equal(await patch, 'refuse');
  await flush();
  const summary = h.manager.sessionSummary(lead);
  assert.ok(summary);
  assert.deepEqual(
    readSessionNotices(lead, summary.providerSessionId ?? lead, 'primary').map(
      (notice) => notice.text,
    ),
    [
      'Asked: Run: npm publish\nAnswered: Allow once',
      'Asked: Run: vercel --prod\nAnswered: Deny',
      'Asked: Apply patch: --- a.ts\n+++ b.ts\nAnswered: Deny',
    ],
  );
});

test('each answer to a change of the same file keeps the change it covered', async (t) => {
  const { h, id, projects, respond, flush, appSessionId } = await stoppedWorker(t);
  const lead = projects.leadRecord(id).lead.appSessionId;
  assert.ok(lead);
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const changes = [
    ['first', '@@ -1 +1 @@\n-const a = 1;\n+const a = 2;', 'proceed_once'],
    ['second', '@@ -1 +1 @@\n-const a = 1;\n+const a = 3;', 'refuse'],
  ] as const;
  for (const [requestId, diff, outcome] of changes) {
    const pending = interactions.requestApproval({
      request: {
        appSessionId,
        requestId,
        kind: 'apply_patch',
        title: 'Apply patch',
        detail: 'example.ts',
        diff,
        raw: outsideDelete,
        canAlwaysAllow: false,
      },
      confirmationType: 'apply_patch',
    });
    await flush();
    await respond(requestId, outcome);
    assert.equal(await pending, outcome);
  }
  await flush();
  const summary = h.manager.sessionSummary(lead);
  assert.ok(summary);
  assert.deepEqual(
    readSessionNotices(lead, summary.providerSessionId ?? lead, 'primary').map(
      (notice) => notice.text,
    ),
    [
      'Asked: Apply patch: example.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\nAnswered: Allow once',
      'Asked: Apply patch: example.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 3;\nAnswered: Deny',
    ],
  );
});

test('long gated changes to one file each replay with the whole change, once', async (t) => {
  const { h, id, runtime, projects, flush, appSessionId } = await askingWorker(t);
  const lead = projects.leadRecord(id).lead.appSessionId;
  assert.ok(lead);
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const askPatch = (requestId: string, path: string, diff: string, raw: unknown) =>
    interactions.requestApproval({
      request: {
        appSessionId,
        requestId,
        kind: 'apply_patch',
        title: 'Apply patch',
        detail: path,
        diff,
        raw,
        canAlwaysAllow: false,
      },
      confirmationType: 'apply_patch',
    });
  const shared = `@@ -1 +1 @@\n-${'x'.repeat(600)}\n`;
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects, runtime }),
    () => undefined,
  );
  const outside = '/outside/example.ts';
  const gated: string[] = [];
  for (const [requestId, diff] of [
    ['gate-1', `${shared}+one`],
    ['gate-2', `${shared}+two`],
  ]) {
    const pending = askPatch(requestId, outside, diff, {
      changes: [{ path: outside, kind: { type: 'delete' } }],
    });
    await flush();
    const gate = projects.read(id).waiting[0];
    assert.ok(gate?.kind === 'gate');
    const named = gate.text.includes(outside) ? '' : `\n${outside}`;
    gated.push(`${gate.text}${named}\n${diff}`);
    await handle({
      type: 'project.answer',
      requestId: `tap-${requestId}`,
      projectId: id,
      waitingId: gate.id,
      answer: 'Deny',
    });
    assert.equal(await pending, 'refuse');
  }
  await flush();
  const summary = h.manager.sessionSummary(lead);
  assert.ok(summary);
  const prompts = readSessionNotices(lead, summary.providerSessionId ?? lead, 'primary').map(
    (notice) => /^Asked: ([\s\S]+)\nAnswered: Deny$/.exec(notice.text ?? '')?.[1],
  );
  assert.deepEqual(prompts, gated);
});
test('two changes that differ only in trailing spaces replay apart', async (t) => {
  const { h, id, projects, respond, flush, appSessionId } = await stoppedWorker(t);
  const lead = projects.leadRecord(id).lead.appSessionId;
  assert.ok(lead);
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const changes = ['@@ -1 +1 @@\n-a\n+b', '@@ -1 +1 @@\n-a\n+b  '];
  for (const [index, diff] of changes.entries()) {
    const requestId = `edit-${String(index)}`;
    const pending = interactions.requestApproval({
      request: {
        appSessionId,
        requestId,
        kind: 'edit',
        title: 'Edit file',
        detail: 'example.ts',
        diff,
        raw: outsideDelete,
        canAlwaysAllow: false,
      },
      confirmationType: 'edit',
    });
    await flush();
    await respond(requestId, 'refuse');
    assert.equal(await pending, 'refuse');
  }
  await flush();
  const summary = h.manager.sessionSummary(lead);
  assert.ok(summary);
  assert.deepEqual(
    readSessionNotices(lead, summary.providerSessionId ?? lead, 'primary').map(
      (notice) => notice.text,
    ),
    changes.map((diff) => `Asked: Edit file: example.ts\n${diff}\nAnswered: Deny`),
  );
});
test('Always allow never answers a gated step for the user the next time it asks', async (t) => {
  const { h, id, projects, ask, respond, flush } = await askingWorker(t);
  const cards = () =>
    h.events.flatMap((event) => (event.type === 'approval.requested' ? [event.request] : []));
  for (const requestId of ['first', 'second']) {
    const pending = ask(requestId, 'vercel --prod', true);
    await flush();
    assert.equal(cards().at(-1)?.requestId, requestId);
    assert.equal(cards().at(-1)?.canAlwaysAllow, false);
    assert.equal(projects.read(id).waiting[0]?.request?.requestId, requestId);
    await respond(requestId, 'proceed_always');
    assert.equal(await pending, 'proceed_once');
    await flush();
  }
});

test("the lead's stored chat keeps each answer the user gave, and none that was not taken", async (t) => {
  const { h, id, runtime, projects, ask, respond, flush, appSessionId } = await askingWorker(t);
  const lead = projects.leadRecord(id).lead.appSessionId;
  assert.ok(lead);
  const kept = () =>
    h.events.flatMap((event) =>
      event.type === 'event.appended' &&
      event.event.appSessionId === lead &&
      event.event.kind === 'status' &&
      event.event.text?.startsWith('Asked: ')
        ? [event.event.text]
        : [],
    );
  const events: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects, runtime }),
    (event) => events.push(event),
  );
  const gated = ask('deploy', 'vercel --prod');
  await flush();
  const gate = projects.read(id).waiting[0];
  assert.ok(gate);
  await handle({
    type: 'project.answer',
    requestId: 'tap-1',
    projectId: id,
    waitingId: gate.id,
    answer: 'Deny',
  });
  assert.equal(await gated, 'refuse');
  assert.deepEqual(kept(), [`Asked: ${gate.text}\nAnswered: Deny`]);
  // A step no gate holds runs on its own: the user gave no answer to keep.
  assert.equal(await ask('status', 'git status'), 'proceed_once');
  await flush();
  assert.equal(kept().length, 1);
  // A gate answered in the worker's own chat reads as the gate it settles.
  const approved = ask('again', 'vercel --prod');
  await flush();
  const second = projects.read(id).waiting[0];
  assert.ok(second);
  await respond('again', 'proceed_once');
  assert.equal(await approved, 'proceed_once');
  assert.equal(kept().at(-1), `Asked: ${second.text}\nAnswered: Approve`);
  // An answer to a request nothing waits on is not taken: its card goes, unanswered.
  const before = h.events.length;
  await respond('status', 'refuse');
  assert.deepEqual(
    h.events.slice(before).filter((event) => event.type === 'interaction.cancelled'),
    [{ type: 'interaction.cancelled', appSessionId, requestId: 'status' }],
  );
  assert.equal(kept().length, 2);
  const summary = h.manager.sessionSummary(lead);
  assert.ok(summary);
  const stored = readSessionNotices(lead, summary.providerSessionId ?? lead, 'primary');
  assert.deepEqual(
    stored.map((notice) => notice.text),
    kept(),
  );
});
