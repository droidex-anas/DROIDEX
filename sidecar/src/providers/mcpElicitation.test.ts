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

for (const [constraint, invalid, valid] of [
  [{ pattern: '^[A-Z]{3}$' }, 'red', 'RED'],
  [{ format: 'email' }, 'not-an-email', 'team@example.org'],
  [{ format: 'uri' }, '/relative', 'https://example.org/path'],
  [{ format: 'date' }, '2025-02-29', '2024-02-29'],
  [{ format: 'date-time' }, '2024-02-29T25:00:00Z', '2024-02-29T12:00:00+02:00'],
] as const) {
  test(`MCP validates ${JSON.stringify(constraint)} for typed and renderer replies`, async () => {
    const string = { type: 'string', ...constraint };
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
}

test('MCP multi-select preserves advertised empty and whitespace labels', async () => {
  const properties = {
    value: { type: 'array', items: { type: 'string', enum: ['red', '', ' '] } },
  };
  for (const [input, expected] of [
    ['["red",""]', ['red', '']],
    [[' '], [' ']],
    [' ', [' ']],
  ]) {
    const { answer, pending } = form(properties);
    assert.ok(answer(input, Array.isArray(input)));
    assert.deepEqual(await pending, {
      action: 'accept',
      content: { value: expected },
    });
  }
});

test('MCP validates RFC 3986 components without URL normalization', async () => {
  const properties = { value: { type: 'string', format: 'uri' } };
  for (const uri of [
    'https://example.org/path?q=1#frag',
    'http://[::1]:8080/a',
    'urn:isbn:0451450523',
    'mailto:user@example.com',
    'data:text/plain,hi',
    'https://user:pass@[vF.a:b]/caf%C3%A9?q/?#f/?',
  ]) {
    const { answer, pending } = form(properties);
    assert.ok(answer(uri, false));
    assert.deepEqual(await pending, { action: 'accept', content: { value: uri } });
  }
  for (const uri of [
    'https://example.org/café',
    'https://example.org/a[0]',
    'https://example.org/doc#a#b',
    'https://example.org/a\\b',
    'https://example.org/%ZZ',
    'https://example.org/?a[0]',
    'https://example.org/#[]',
    'http://[bad]/',
    'http://[::1]:abc/',
    'http://a@b@host/',
  ]) {
    const { answer, pending } = form(properties);
    assert.throws(() => answer(uri, false), /Invalid answer/, uri);
    assert.ok(answer(uri, true));
    assert.deepEqual(await pending, { action: 'cancel' });
  }
});

test('MCP cancels a backtracking pattern promptly', async () => {
  const { answer, pending } = form({ value: { type: 'string', pattern: '^(a+)+$' } });
  const start = performance.now();
  assert.ok(answer('a'.repeat(30) + '!', true));
  assert.deepEqual(await pending, { action: 'cancel' });
  assert.ok(performance.now() - start < 1000);
});

test('invalid MCP patterns fail closed without settling a typed reply', async () => {
  const { answer, pending } = form({ value: { type: 'string', pattern: '[' } });
  assert.throws(() => answer('abc', false), /Invalid answer/);
  assert.ok(answer('abc', true));
  assert.deepEqual(await pending, { action: 'cancel' });
});

test('an exact MCP choice takes precedence over a JSON selection list', async () => {
  const literal = '["red","blue"]';
  const { answer, pending } = form({
    value: { type: 'array', items: { type: 'string', enum: [literal, 'red', 'blue'] } },
  });
  assert.ok(answer(literal, false));
  assert.deepEqual(await pending, { action: 'accept', content: { value: [literal] } });
});

test('a lead can select multiple MCP choices containing commas and spaces with JSON', async () => {
  const choices = [' read, write ', 'audit'];
  const { answer, pending } = form({
    value: { type: 'array', minItems: 2, items: { type: 'string', enum: choices } },
  });
  assert.ok(answer('[" read, write ", "audit"]', false));
  assert.deepEqual(await pending, { action: 'accept', content: { value: choices } });
});

test('MCP preserves exact comma labels and renderer selections', async () => {
  const options = ['red, blue', 'red', 'blue'];
  for (const input of ['red, blue', ' red, ,blue, red ', ['red', 'blue']]) {
    const { answer, pending } = form({
      value: { type: 'array', items: { type: 'string', enum: options } },
    });
    assert.ok(answer(input, Array.isArray(input)));
    assert.deepEqual(await pending, {
      action: 'accept',
      content: {
        value: input === 'red, blue' ? [input] : ['red', 'blue'],
      },
    });
  }
});
