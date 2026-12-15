import test from 'node:test';
import assert from 'node:assert/strict';
import { withoutSubject } from './projectNames';

test('a gate drops only the agent that opens it; its command stays exactly as it will run', () => {
  const command = 'Command: rm -rf tasks/T1/workers/W1';
  assert.equal(
    withoutSubject(`T1/W1 wants to run: a cleanup\n${command}\nWhy: T2 needs the space`),
    `Wants to run: a cleanup\n${command}\nWhy: T2 needs the space`,
  );
  assert.equal(
    withoutSubject(`Add auth tests (T1/W1) wants to run: a cleanup\n${command}`),
    `Wants to run: a cleanup\n${command}`,
  );
});
