import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptEvent } from '@droidex/protocol';
import { toolEventImages } from './toolImages';

const event = (fields: Partial<TranscriptEvent>): TranscriptEvent => ({
  id: fields.toolUseId ?? 'id',
  appSessionId: 'app',
  sourceSessionId: 'session',
  role: 'primary',
  ts: 0,
  kind: 'tool_call',
  ...fields,
});
const read = (id: string, file: string) =>
  event({ kind: 'tool_call', toolUseId: id, toolName: 'Read', toolArgs: { file_path: file } });

test('a run shows the pictures its finished calls returned or read, each once', () => {
  const events = [
    read('saved', '/tmp/a.png'),
    event({ kind: 'tool_result', toolUseId: 'saved', images: ['/store/tool-a.png'] }),
    read('plain', '/tmp/b.png'),
    event({ kind: 'tool_result', toolUseId: 'plain', text: '' }),
    read('failed', '/tmp/c.png'),
    event({ kind: 'tool_result', toolUseId: 'failed', isError: true, text: 'No such file' }),
    read('pending', '/tmp/d.png'),
    read('code', '/tmp/e.ts'),
    event({ kind: 'tool_result', toolUseId: 'code', text: 'export {}' }),
    event({ toolUseId: 'query', toolName: 'read_docs', toolArgs: { query: 'logo.png' } }),
    event({ kind: 'tool_result', toolUseId: 'query', text: 'No page found' }),
    event({ kind: 'tool_result', toolUseId: 'again', images: ['/store/tool-a.png'] }),
    // A result answers the latest call with its id so far, not a later reuse.
    read('reused', '/tmp/f.png'),
    event({ kind: 'tool_result', toolUseId: 'reused', text: '' }),
    read('reused', '/tmp/g.ts'),
  ];
  assert.deepEqual(toolEventImages(events), ['/store/tool-a.png', '/tmp/b.png', '/tmp/f.png']);
});

test("a read of the user's own attachment shows no picture", () => {
  const attachment = `/data/chat-attachments/objects/${'a'.repeat(64)}.png`;
  const events = [
    read('mine', attachment),
    event({ kind: 'tool_result', toolUseId: 'mine', images: ['/store/copy.png'] }),
  ];
  assert.deepEqual(toolEventImages(events), []);
});

test('a picture of a Mac app waits in the row of the step that took it', () => {
  const events = [
    event({
      toolUseId: 'shot',
      toolName: 'mcp__droidex-computer__computer_use',
      toolArgs: { action: 'screenshot', app: 'Notes' },
    }),
    event({ kind: 'tool_result', toolUseId: 'shot', images: ['/store/notes.jpg'] }),
  ];
  assert.deepEqual(toolEventImages(events), []);
});
