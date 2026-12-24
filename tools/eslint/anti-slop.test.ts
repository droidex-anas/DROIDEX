import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';

test('anti-slop rules reject chained casts, conditional empty spreads, and silent catches', async () => {
  // These rules read syntax only; building the type program costs seconds.
  const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked });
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
