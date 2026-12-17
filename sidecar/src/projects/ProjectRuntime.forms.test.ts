import assert from 'node:assert/strict';
import test from 'node:test';
import type { ElicitationSchema } from '@agentclientprotocol/sdk/unstable';
import { openCodeElicitation } from '../providers/opencode/opencodePermissions.js';
import { runningWorker } from '../testing/projectRuntimeFixture.js';

async function formWorker(t: test.TestContext) {
  const context = await runningWorker(t);
  const { h, appSessionId, flush } = context;
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const elicit = async (requestedSchema: ElicitationSchema) => {
    const form = openCodeElicitation(
      { mode: 'form', sessionId: appSessionId, message: 'Settings', requestedSchema },
      interactions,
    );
    const event = h.events.findLast((e) => e.type === 'question.requested');
    assert.ok(event?.type === 'question.requested');
    await flush();
    return { form, formId: event.question.requestId };
  };
  return { ...context, elicit };
}

test('a lead answers a v2 choice and custom companion with one reply', async (t) => {
  const { call, flush, elicit } = await formWorker(t);
  for (const [reply, content] of [
    [{ option: 'red' }, { color: 'red' }],
    [{ text: 'blue' }, { color: 'blue' }],
    [{ text: 'green' }, { color_custom: 'green' }],
  ] as const) {
    const { form, formId } = await elicit({
      properties: {
        color: {
          type: 'string',
          title: 'Color',
          description: 'Which color?',
          enum: ['red', 'blue'],
        },
        color_custom: { type: 'string' },
      },
      required: ['color'],
    });
    assert.match(await call('list_agents', {}), /Which color/);
    await call('answer_agent', { task: 'T1', request_id: formId, ...reply });
    assert.deepEqual(await form, { action: 'accept', content });
    await flush();
  }
});

test('answer_agent preserves exact choices and rejects unmatched blank form lines', async (t) => {
  const { call, elicit, flush } = await formWorker(t);
  const { form, formId } = await elicit({
    type: 'object',
    properties: {
      color: { type: 'string', enum: [' red ', 'red'] },
      spacing: { type: 'string', enum: ['   ', 'none'] },
      name: { type: 'string' },
    },
    required: ['color', 'spacing', 'name'],
  });
  const answer = (text: string, refusal?: RegExp) =>
    call('answer_agent', { task: 'T1', request_id: formId, text }, refusal);
  await answer(' red \n  \nSample', /one non-empty line/);
  await answer(' red \n   \n   ', /one non-empty line/);
  await answer(' red \r\n   \r\nSample');
  assert.deepEqual(await form, {
    action: 'accept',
    content: { color: ' red ', spacing: '   ', name: 'Sample' },
  });
  await flush();
  const blank = await elicit({
    type: 'object',
    properties: { spacing: { type: 'string', enum: ['   ', 'none'] }, note: { type: 'string' } },
    required: ['spacing'],
  });
  await call('answer_agent', { task: 'T1', request_id: blank.formId, text: '   \n' });
  assert.deepEqual(await blank.form, { action: 'accept', content: { spacing: '   ' } });
  await flush();
});

test('answer_agent trims typed fields but not choice labels', async (t) => {
  const { call, elicit, flush } = await formWorker(t);
  for (const color of ['red', ' red ']) {
    const { form, formId } = await elicit({
      type: 'object',
      properties: {
        color: { type: 'string', enum: [' red ', 'red'] },
        ok: { type: 'boolean' },
      },
      required: ['color', 'ok'],
    });
    await call('answer_agent', { task: 'T1', request_id: formId, text: `${color}\n true ` });
    assert.deepEqual(await form, { action: 'accept', content: { color, ok: true } });
    await flush();
  }
});

test('answer_agent distinguishes an omitted optional choice from an explicit empty label', async (t) => {
  const { call, elicit, flush } = await formWorker(t);
  for (const [text, content] of [
    ['Alice', { name: 'Alice' }],
    ['Alice\n', { name: 'Alice', token: '' }],
  ] as const) {
    const { form, formId } = await elicit({
      type: 'object',
      properties: {
        name: { type: 'string' },
        token: { type: 'string', enum: ['', 'abc'] },
      },
      required: ['name'],
    });
    await call('answer_agent', { task: 'T1', request_id: formId, text });
    assert.deepEqual(await form, { action: 'accept', content });
    await flush();
  }
});

test('invalid typed answers leave the native question pending for a lead retry', async (t) => {
  const { h, call, flush, appSessionId, elicit } = await formWorker(t);
  const { form, formId } = await elicit({
    type: 'object',
    properties: {
      count: { type: 'integer' },
      ratio: { type: 'number' },
      enabled: { type: 'boolean' },
      color: { type: 'string', enum: ['red', 'blue'] },
      optionalCount: { type: 'integer' },
    },
    required: ['count', 'ratio', 'enabled', 'color'],
  });
  const answer = (text: string, refusal?: RegExp) =>
    call('answer_agent', { task: 'T1', request_id: formId, text }, refusal);
  for (const [i, invalid] of ['1.2', 'NaN', 'yes', 'green'].entries()) {
    await answer(['2', '0.5', 'true', 'red'].with(i, invalid).join('\n'), new RegExp(invalid));
    assert.ok(h.manager.interactions.isQuestionPending(appSessionId, formId));
  }
  await answer('2\n0.5\ntrue\nred');
  assert.deepEqual(await form, {
    action: 'accept',
    content: { count: 2, ratio: 0.5, enabled: true, color: 'red' },
  });
  await flush();
});
