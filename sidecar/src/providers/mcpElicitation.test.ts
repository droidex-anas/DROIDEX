import assert from 'node:assert/strict';
import test from 'node:test';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import { mcpElicitation } from './mcpElicitation.js';

function form(properties: Record<string, unknown>) {
  const h = createInteractionsHarness();
  h.addLiveSession('app');
  const pending = mcpElicitation(
    {
      mode: 'form',
      message: 'Settings',
      requestedSchema: { properties, required: ['value'] },
    },
    h.interactions.interactionsFor({ id: 'app' }),
  );
  const event = h.emitted.at(-1);
  assert.ok(event?.type === 'question.requested');
  const answer = (value: string | string[], renderer: boolean) =>
    h.interactions.respondToQuestion(
      'app',
      event.question.requestId,
      false,
      [
        {
          index: 0,
          question: 'value',
          selected: Array.isArray(value) ? value : [],
          custom: typeof value === 'string' ? value : undefined,
        },
      ],
      renderer,
    );
  return { pending, answer };
}

test('MCP validates a pattern for typed and renderer replies', async () => {
  const [invalid, valid] = ['red', 'RED'];
  const string = { type: 'string', pattern: '^[A-Z]{3}$' };
  for (const properties of [
    { value: string },
    { value: { type: 'string', enum: ['default'] }, value_custom: string },
    { value: { type: 'array', items: string } },
  ]) {
    const array = properties.value.type === 'array';
    const key = 'value_custom' in properties ? 'value_custom' : 'value';
    const accepted = { action: 'accept', content: { [key]: array ? [valid] : valid } };
    const typed = form(properties);
    assert.throws(() => typed.answer(invalid, false), /Invalid answer/);
    assert.ok(typed.answer(valid, false));
    assert.deepEqual(await typed.pending, accepted);
    for (const value of [invalid, valid]) {
      const renderer = form(properties);
      assert.ok(renderer.answer(array ? [value] : value, true));
      assert.deepEqual(await renderer.pending, value === valid ? accepted : { action: 'cancel' });
    }
  }
});

test('MCP cancels a backtracking pattern promptly', async () => {
  const { answer, pending } = form({ value: { type: 'string', pattern: '^(a+)+$' } });
  const start = performance.now();
  assert.ok(answer('a'.repeat(30) + '!', true));
  assert.deepEqual(await pending, { action: 'cancel' });
  assert.ok(performance.now() - start < 1000);
});

test('MCP preserves exact comma or JSON-looking labels and renderer selections', async () => {
  const options = ['red, blue', '["red","blue"]', 'red', 'blue'];
  for (const input of ['red, blue', '["red","blue"]', ' red, ,blue, red ', ['red', 'blue']]) {
    const { answer, pending } = form({
      value: { type: 'array', items: { type: 'string', enum: options } },
    });
    assert.ok(answer(input, Array.isArray(input)));
    assert.deepEqual(await pending, {
      action: 'accept',
      content: {
        value: typeof input === 'string' && options.includes(input) ? [input] : ['red', 'blue'],
      },
    });
  }
});
