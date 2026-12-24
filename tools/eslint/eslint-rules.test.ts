import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';

// These rules read syntax only; sharing one non-typechecked ESLint instance avoids
// loading config and building a TypeScript program four separate times.
const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked });

test('test lint rejects resolving delays while preserving rejection deadlines and event-loop yields', async () => {
  const [result] = await eslint.lintText(
    `
      new Promise((finish, resolve) => setTimeout(resolve, 50));
      new Promise((finish) => setTimeout(finish, 0));
      new Promise((finish) => globalThis.setTimeout(function () { finish(); }, 50, 'value'));
      new Promise((finish, reject) => { function deadline() { reject(); } setTimeout(deadline, 50); });
      new Promise((finish) => { function done(finish) { finish(); } setTimeout(done, 50); });
      new Promise((finish) => { function done() { finish(); } setTimeout(done, 50); });
      new Promise((finish) => { const done = () => finish(); setTimeout(done, 50); });
      new Promise((finish) => { let done = () => finish(); setTimeout(done, 50); });
      new Promise((finish) => { var done = () => finish(); setTimeout(done, 50); });
      new Promise((finish, reject) => { let done = () => finish(); done = () => reject(); setTimeout(done, 50); });
      new Promise((finish, reject) => { var done = () => finish(); var done = () => reject(); setTimeout(done, 50); });
      new Promise((resolve) => { const finish = resolve; setTimeout(finish, 50); });
      new Promise((resolve) => { const finish = resolve; setTimeout(() => finish(), 50); });
      new Promise((resolve, reject) => { let finish = resolve; finish = reject; setTimeout(finish, 50); });
      new Promise((resolve, reject) => { const finish = reject; setTimeout(finish, 50); });
    `,
    { filePath: 'tools/eslint/delay.spec.ts' },
  );
  assert.deepEqual(
    result.messages
      .filter((message) => message.ruleId === 'test-policy/no-sleep')
      .map((message) => message.line),
    [4, 7, 8, 9, 10, 13, 14],
  );
});

test('eslint disables require inline reasons', async () => {
  const [result] = await eslint.lintText(
    `
      // eslint-disable-next-line no-alert
      alert('bad');
      // eslint-disable-next-line no-alert --
      alert('also bad');
      // eslint-disable-policy describes repository guidelines
      // eslint-disable-next-line no-alert -- browser smoke verifies the native prompt path
      alert('fine');
    `,
    { filePath: 'tools/example.test.ts' },
  );
  assert.deepEqual(
    result.messages
      .filter((message) => message.ruleId === 'comment-policy/require-reason')
      .map((message) => message.line),
    [2, 4],
  );
});

test('self-nullish lint rejects duplicated fallbacks only', async () => {
  const [result] = await eslint.lintText(
    `
      const bad = value ?? value;
      const nested = (item.value ?? item.value) ?? fallback;
      const good = value ?? fallback;
      const differentObjects = item.value ?? other.value;
      const statefulCall = readValue() ?? readValue();
    `,
    { filePath: 'src/App.tsx' },
  );
  assert.deepEqual(
    result.messages
      .filter((message) => message.ruleId === 'local-policy/no-self-nullish')
      .map((message) => message.line),
    [2, 3],
  );
});

test('anti-slop rules reject chained casts, conditional empty spreads, and silent catches', async () => {
  const [result] = await eslint.lintText(
    `
      export function bad(input: unknown, flag: boolean) {
        const forged = input as unknown as { id: string };
        const obj = { ...(flag ? { a: 1 } : {}) };
        try {
          return { forged, obj };
        } catch {}
      }
      export function good(input: { id: string }, flag: boolean) {
        const tuple = [input.id] as const;
        const out: { a?: number; id: string } = { id: tuple[0] };
        if (flag) out.a = 1;
        try {
          return out;
        } catch {
          // Best-effort probe; caller handles undefined.
          return undefined;
        }
      }
    `,
    { filePath: 'packages/protocol/src/index.ts' },
  );

  const byRule = (ruleId: string) =>
    result.messages.filter((m) => m.ruleId === ruleId).map((m) => m.line);

  assert.deepEqual(byRule('anti-slop/no-chained-type-assertions'), [3]);
  assert.deepEqual(byRule('anti-slop/no-conditional-empty-object-spread'), [4]);
  assert.deepEqual(byRule('anti-slop/no-silent-empty-catch'), [7]);
});
