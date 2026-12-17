import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtifactRecord, ProjectView, TranscriptEvent } from '@droidex/protocol';
import { outputsByReply } from './projectOutputs';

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
      title: 'Parse nested blocks',
      state: 'done',
      workers: [
        {
          id: 'W1',
          title: 'Parse nested blocks',
          label: 'builder',
          harness: 'droid',
          appSessionId: 'w1',
          state: 'done',
        },
      ],
    },
    {
      id: 'T2',
      title: 'Test the parser',
      state: 'working',
      workers: [
        {
          id: 'W2',
          title: 'Test the parser',
          label: 'builder',
          harness: 'droid',
          appSessionId: 'w2',
          state: 'working',
        },
      ],
    },
  ],
  waiting: [],
  createdAt: 1,
  updatedAt: 1,
};

const artifact = (title: string, appSessionId: string, createdAt: number): ArtifactRecord => ({
  id: title,
  kind: 'doc',
  title,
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

const lead = { appSessionId: 'lead', sourceSessionId: 'lead', role: 'primary' as const };
const ask = (id: string, ts: number): TranscriptEvent => ({
  ...lead,
  id,
  kind: 'text',
  author: 'user',
  text: 'Go on',
  ts,
});
// A notify_user call and how it ended: posted, interrupted, or with no result at all.
const update = (
  id: string,
  ts: number,
  args: { kind: string; text: string; task?: string },
  end: 'posted' | 'interrupted' | 'none' = 'posted',
): TranscriptEvent[] => [
  {
    ...lead,
    id,
    kind: 'tool_call',
    toolName: 'mcp__droidex-project__notify_user',
    toolUseId: id,
    toolArgs: args,
    ts,
  },
  ...(end === 'none'
    ? []
    : [
        {
          ...lead,
          id: `${id}-result`,
          kind: 'tool_result' as const,
          toolUseId: id,
          text: 'Posted.',
          ...(end === 'interrupted' ? { interrupted: true as const } : {}),
          ts: ts + 1,
        },
      ]),
];

test('each output shows once, under the shown update that announces it', () => {
  const chat = [
    ask('a', 1),
    ...update('u1', 10, { kind: 'result', text: 'Starting T1.', task: 'T1' }),
    ...update('u2', 12, { kind: 'result', text: 'T1 is done; see the Parser Report.', task: 'T1' }),
    ask('b', 20),
    ...update('u3', 30, { kind: 'blocker', text: 'I need a deploy token.' }),
    ask('c', 39),
    ...update('u4', 40, { kind: 'result', text: 'T2 is underway.', task: 'T2' }),
    ...update('u6', 50, { kind: 'summary', text: 'Half the plan is done.' }),
    ...update('u5', 55, { kind: 'summary', text: 'All in the Library.' }, 'interrupted'),
    ask('d', 59),
    ...update('u7', 60, { kind: 'result', text: 'T2 has its tests.', task: 'T2' }),
    ...update('u8', 70, { kind: 'result', text: 't2-notes are in.', task: 'T2' }, 'none'),
  ];
  const artifacts = [
    // Saved before the update that names it, which settled as its turn's reply.
    artifact('Parser report', 'w1', 5),
    // The turn's earlier update on T2 folded, so the running turn's one takes it.
    artifact('t2-notes', 'w2', 35),
    // A blocker on something else does not claim it; the summary does.
    artifact('lead-made', 'lead', 25),
    artifact('too-late', 'w2', 80),
  ];
  for (const live of [true, false]) {
    const found = outputsByReply([chat], project, artifacts, live);
    const shown = Object.fromEntries(
      [...found].map(([id, list]) => [id, list.map((entry) => entry.title)]),
    );
    assert.deepEqual(shown, {
      u2: ['Parser report'],
      u7: ['t2-notes'],
      u6: ['lead-made'],
    });
  }
});

const prose = (id: string, ts: number, text: string): TranscriptEvent => ({
  ...lead,
  id,
  kind: 'text',
  text,
  ts,
});

test("a lead's prose reply announces outputs as its updates do, but a greeting claims none", () => {
  const chat = [
    ask('a', 1),
    prose('p1', 10, 'Hi! What should we build?'),
    ask('b', 20),
    ...update('u1', 30, { kind: 'result', text: 'Starting T1.', task: 'T1' }),
    // Written after the update, so it is the turn's reply and the update folds.
    prose('p2', 40, 'T1 is done.'),
    ask('c', 50),
    prose('p3', 60, 'The parser report'),
    { ...lead, id: 'r', kind: 'thinking', text: 'Anything else?', ts: 61 },
    // The chat joins both fragments into one reply, shown on the last one.
    prose('p4', 62, 'is ready.'),
  ];
  const artifacts = [
    artifact('t1-log', 'w1', 5),
    artifact('Parser report', 'w1', 55),
    artifact('lead-made', 'lead', 5),
  ];
  const found = outputsByReply([chat], project, artifacts, false);
  const shown = Object.fromEntries(
    [...found].map(([id, list]) => [id, list.map((entry) => entry.title)]),
  );
  assert.deepEqual(shown, { p2: ['t1-log'], p4: ['Parser report'] });
});
