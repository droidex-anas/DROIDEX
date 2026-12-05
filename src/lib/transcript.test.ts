import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEvent } from './transcript';
import type { TranscriptEvent } from '@droidex/protocol';

function ev(extra: Partial<TranscriptEvent>): TranscriptEvent {
  return {
    id: 'e',
    appSessionId: 'm',
    sourceSessionId: 'primary',
    role: 'primary',
    ts: 0,
    kind: 'text',
    ...extra,
  } as TranscriptEvent;
}

test('classifyEvent separates chat, plan, child, edit, tool, and error content', () => {
  const cases: Array<[Partial<TranscriptEvent>, string]> = [
    [{ kind: 'text', author: 'user', text: 'hi' }, 'user'],
    [{ kind: 'text', text: 'answer' }, 'assistant_chat'],
    [{ kind: 'thinking', text: '...' }, 'thought'],
    // A TodoWrite is a plan update, not a file edit.
    [
      { kind: 'tool_call', toolName: 'TodoWrite', toolArgs: { todos: '1. [pending] x' } },
      'plan_update',
    ],
    // A project lead's reminder is one to-do, not a rewritten checklist.
    [
      { kind: 'tool_call', toolName: 'droidex-sessions___todo_add', toolArgs: { text: 'Check' } },
      'tool_activity',
    ],
    [
      { kind: 'tool_call', toolName: 'Task', toolArgs: { subagent_type: 'worker' } },
      'child_session_event',
    ],
    [
      {
        kind: 'tool_call',
        toolName: 'Edit',
        toolArgs: { file_path: '/a.ts', old_str: 'a', new_str: 'b' },
      },
      'file_edit',
    ],
    [{ kind: 'tool_call', toolName: 'Grep', toolArgs: {} }, 'tool_activity'],
    [{ kind: 'compaction' }, 'compaction'],
    [{ kind: 'status', text: 'Working' }, 'status'],
    [{ kind: 'error', text: 'boom', isError: true }, 'error'],
    [{ kind: 'tool_result', toolName: 'Execute', isError: true }, 'error'],
  ];
  for (const [event, expected] of cases) {
    assert.equal(classifyEvent(ev(event)), expected, JSON.stringify(event));
  }
});
