import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtifactRecord, ProjectView, TranscriptEvent } from '@droidex/protocol';
import { outputsByUpdate } from './projectOutputs';

const project: ProjectView = {
  id: 'p',
  name: 'Parser',
  goal: 'Rewrite the parser',
  cwd: '/repo',
  folder: '/projects/p',
  lead: { provider: 'droid', appSessionId: 'lead' },
  tasks: [
    {
      id: 'T1',
      state: 'done',
      workers: [
        { id: 'W1', label: 'builder', harness: 'droid', appSessionId: 'w1', state: 'done' },
      ],
    },
    {
      id: 'T2',
      state: 'working',
      workers: [
        { id: 'W2', label: 'builder', harness: 'droid', appSessionId: 'w2', state: 'working' },
      ],
    },
  ],
  waiting: [],
  createdAt: 1,
  updatedAt: 1,
};

const artifact = (id: string, appSessionId: string, createdAt: number): ArtifactRecord => ({
  id,
  kind: 'doc',
  title: id,
  mimeType: 'text/markdown',
  ext: 'md',
  sizeBytes: 1,
  authorKind: 'agent',
  appSessionId,
  projectId: 'p',
  tags: [],
  previewText: '',
  versionCount: 1,
  currentVersion: 1,
  pinned: false,
  archived: false,
  createdAt,
  updatedAt: createdAt,
});

const update = (id: string, ts: number, task?: string): TranscriptEvent => ({
  id,
  appSessionId: 'lead',
  sourceSessionId: 'lead',
  role: 'primary',
  kind: 'tool_call',
  toolName: 'mcp__droidex-project__notify_user',
  toolUseId: id,
  toolArgs: { kind: 'result', text: 'x', ...(task ? { task } : {}) },
  ts,
});

test('each output shows once, under the first update about its task or the Project after it was saved', () => {
  const failed: TranscriptEvent = {
    id: 'u3-result',
    appSessionId: 'lead',
    sourceSessionId: 'lead',
    role: 'primary',
    kind: 'tool_result',
    toolUseId: 'u3',
    isError: true,
    ts: 31,
  };
  const chats = [
    [update('u1', 10, 'T1'), update('u2', 20, 'T2')],
    [update('u3', 30), failed, update('u4', 40)],
  ];
  const found = outputsByUpdate(chats, project, [
    artifact('t1-early', 'w1', 5),
    artifact('t1-late', 'w1', 15),
    artifact('t2', 'w2', 18),
    artifact('lead-made', 'lead', 35),
    artifact('after-all', 'w2', 50),
  ]);
  const ids = (key: string) => found.get(key)?.map((entry) => entry.id);
  assert.deepEqual(ids('u1'), ['t1-early']);
  assert.deepEqual(ids('u2'), ['t2']);
  assert.equal(ids('u3'), undefined);
  assert.deepEqual(ids('u4'), ['t1-late', 'lead-made']);
  assert.equal(found.size, 3);
});
