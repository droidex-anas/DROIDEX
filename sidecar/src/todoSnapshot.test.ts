import assert from 'node:assert/strict';
import test from 'node:test';

import type { TranscriptEvent } from '@droidex/protocol';
import { withTodoSnapshot } from './todoSnapshot.js';

const call = (toolName: string, toolArgs: unknown): TranscriptEvent => ({
  id: 'e1',
  appSessionId: 'app-1',
  sourceSessionId: 'app-1',
  role: 'primary',
  ts: 1,
  kind: 'tool_call',
  toolName,
  toolArgs,
  toolUseId: 'toolu_1',
});

test('a list of steps becomes the numbered snapshot the plan card reads', () => {
  const event = withTodoSnapshot(
    call('todowrite', {
      todos: [
        { content: 'Read the parser', status: 'completed', activeForm: 'Reading the parser' },
        { content: 'Fix the\nbug', status: 'inProgress' },
        { content: 'Dropped idea', status: 'cancelled' },
        { content: 'Ship it', status: 'pending', priority: 'high' },
      ],
    }),
  );

  assert.deepEqual(event.toolArgs, {
    todos: '1. [completed] Read the parser\n2. [in_progress] Fix the bug\n3. [pending] Ship it',
  });
});

test('a snapshot already in shape and other tools pass through untouched', () => {
  const droid = call('TodoWrite', { todos: '1. [pending] Ship it' });
  const other = call('Bash', { todos: [{ content: 'x', status: 'pending' }] });

  assert.equal(withTodoSnapshot(droid), droid);
  assert.equal(withTodoSnapshot(other), other);
});
