import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptEvent } from '@droidex/protocol';
import { openedPullRequests } from './openedPullRequests.js';

test('a PR is followed by the link its command printed, or without one where Devin shows none', () => {
  const opened: (string | undefined)[] = [];
  const follow = openedPullRequests((_, url) => opened.push(url));
  const run = (command: string, text: string) => {
    const event = { role: 'primary', appSessionId: 'chat', toolUseId: command };
    follow({ ...event, kind: 'tool_call', toolArgs: { command } } as TranscriptEvent);
    follow({ ...event, kind: 'tool_result', text } as TranscriptEvent);
  };
  run('gh pr create --fill', 'https://github.com/o/r/pull/1\n');
  run('git push && gh pr create --fill', 'Exited with code 0');
  run('gh pr create --title "Say what --help does" \\\n  --head feature/x', 'Exited with code 0');
  run('gh pr create --help', 'Exited with code 0');
  run('rg "gh pr create" docs', 'Exited with code 0');
  run('gh pr create --help', 'Create a pull request on GitHub.');
  assert.deepEqual(opened, ['https://github.com/o/r/pull/1', undefined, 'feature/x']);
});
