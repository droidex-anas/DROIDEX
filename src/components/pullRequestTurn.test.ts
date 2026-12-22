import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptEvent } from '@droidex/protocol';
import { pullRequestTurns } from './pullRequestTurn';

const pull = (number: number) => `https://github.com/org/repo/pull/${String(number)}`;
let ids = 0;
const event = (fields: Partial<TranscriptEvent>): TranscriptEvent => ({
  id: `event-${String(ids++)}`,
  appSessionId: 'chat',
  sourceSessionId: 'chat',
  role: 'primary',
  ts: ids,
  kind: 'text',
  ...fields,
});
const prompt = (id: string, text: string) => event({ id, text, author: 'user' });
const run = (command: string, output: string, isError = false) => {
  const toolUseId = `call-${String(ids)}`;
  return [
    event({ kind: 'tool_call', toolName: 'Bash', toolArgs: { command }, toolUseId }),
    event({ kind: 'tool_result', text: output, isError, toolUseId }),
  ];
};

test('each PR has its card under the last settled turn that worked on it', () => {
  const events = [
    prompt('open', 'Open both'),
    ...run('gh pr create --fill', `${pull(1)}\n`),
    ...run('gh pr create --fill', `${pull(2)}\n`),
    prompt('push', 'Fix the lint'),
    ...run('git push', ''),
    prompt('refused', 'Push again'),
    ...run('git push', 'rejected', true),
    prompt('auto', `Auto-fix PR ${pull(2)} (head abc).\nnote\nrules\nChecks failed: lint\n{}`),
    ...run('git push', ''),
    prompt('watch', 'Follow another one'),
    event({
      kind: 'tool_call',
      toolName: 'mcp__droidex-sessions__pr_watch_set',
      toolArgs: { mode: 'notify', pr: 3 },
    }),
    prompt('reply', 'And #33?'),
    event({ text: 'Here is #33, which is not #333.' }),
    prompt('live', 'And now?'),
    event({ text: 'Looking at #1, #2 and #3.' }),
  ];
  const urls = [1, 2, 3, 33, 4].map(pull);
  assert.deepEqual(pullRequestTurns(events, urls, pull(1), true), [
    { url: pull(1), turnId: 'push', action: 'pushed' },
    { url: pull(2), turnId: 'auto', action: 'pushed' },
    { url: pull(3), turnId: 'watch', action: undefined },
    { url: pull(33), turnId: 'reply', action: undefined },
  ]);
  assert.deepEqual(pullRequestTurns(events.slice(0, 5), urls, pull(1), false), [
    { url: pull(1), turnId: 'open', action: 'opened' },
    { url: pull(2), turnId: 'open', action: 'opened' },
  ]);
});
