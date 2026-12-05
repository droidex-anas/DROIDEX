import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';

test('self-nullish lint rejects duplicated fallbacks only', async () => {
  const eslint = new ESLint();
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
