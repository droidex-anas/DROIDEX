import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';

test('self-nullish lint rejects duplicated fallbacks only', async () => {
  // These rules read syntax only; building the type program costs seconds.
  const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked });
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
