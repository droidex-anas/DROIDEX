import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { TranscriptEvent } from '@droidex/protocol';

import { end, plan, project, start, toolCaller } from '../testing/leadToolFixture.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import type { RescueToolPort } from './rescueTools.js';

function event(kind: TranscriptEvent['kind'], text: string, i: number): TranscriptEvent {
  return {
    id: `e${String(i)}`,
    appSessionId: 'worker-W1',
    sourceSessionId: 'worker-W1',
    role: 'primary',
    ts: i,
    kind,
    text,
  };
}

async function rescuing(t: TestContext) {
  const { call, id, service } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  await call('interrupt_agent', end);
  await service.beginRescue(id, 'T1', {
    appSessionId: 'rescue-1',
    workerId: 'W1',
    workerAppSessionId: 'worker-W1',
  });
  return { id, service };
}

test('rescue needs input rejects prose alone and sends an explicit question', async (t) => {
  const { id, service } = await rescuing(t);
  const rescue = toolCaller(
    createProjectMcpServer({ projectId: id, role: 'rescue', taskId: 'T1' }, service, {
      current: () => ({ appSessionId: 'rescue-1', harness: 'droid' }),
      transcript: async () => [],
      finished: () => undefined,
    }),
  );
  const input = { status: 'needs input', message: 'I finished the build.' };
  await rescue('report', input, /needs a question/);
  await rescue('report', { ...input, question: 'Deploy now?' });
  assert.match(service.leadRecord(id).inbox.at(-1)?.text ?? '', /needs: Deploy now\?$/);
});

test('read_transcript pages the stopped worker in order, with long outputs cut, for the current rescue only', async (t) => {
  const { id, service } = await rescuing(t);
  const transcript = [
    event('tool_result', 'o'.repeat(5_000), 0),
    ...Array.from({ length: 30 }, (_, i) => event('text', 'x'.repeat(3_000), i + 1)),
  ];
  let rescuer = 'rescue-1';
  const read = t.mock.fn<RescueToolPort['transcript']>(() => Promise.resolve(transcript));
  const server = createProjectMcpServer({ projectId: id, role: 'rescue', taskId: 'T1' }, service, {
    current: () => ({ appSessionId: rescuer, harness: 'droid' }),
    transcript: read,
    finished: () => undefined,
  });
  const rescue = toolCaller(server);
  const first = JSON.parse(await rescue('read_transcript', { offset: 0 }));
  assert.deepEqual(
    read.mock.calls.map(({ arguments: [appSessionId] }) => appSessionId),
    ['worker-W1'],
  );
  assert.equal(first.total_entries, 31);
  const entries = first.entries_text.split('\n\n');
  assert.equal(
    entries[0],
    `[0] tool output: ${'o'.repeat(1_968)}\n[Content cut to fit the limit.]`,
  );
  assert.ok(first.entries_text.length <= 40_000);
  assert.equal(first.next_offset, entries.length);
  const second = JSON.parse(await rescue('read_transcript', { offset: first.next_offset }));
  assert.match(second.entries_text, new RegExp(`^\\[${String(first.next_offset)}\\] assistant: x`));
  rescuer = 'rescue-2';
  await rescue(
    'read_transcript',
    { offset: 0 },
    /^You are no longer the rescue agent on T1\. Nothing was changed\.$/,
  );
});
