import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';

test('eslint disables require inline reasons', async () => {
  const eslint = new ESLint();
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
