import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentProcess, PullRequestUpdate, TranscriptEvent } from '@droidex/protocol';
import { adaptEvent } from '../../hooks/storeEvents';
import { initialState, reducer } from '../../hooks/useStore';
import { commandTypedByAgent, droidWatches, finishedCommands } from './backgroundActivity';

function event(id: string, fields: Partial<TranscriptEvent>): TranscriptEvent {
  return {
    id,
    appSessionId: 's1',
    sourceSessionId: 's1',
    role: 'primary',
    ts: 0,
    kind: 'text',
    ...fields,
  };
}

function run(id: string, command: string, startedAt: number, result?: Partial<TranscriptEvent>) {
  const call = event(id, {
    kind: 'tool_call',
    toolName: 'Execute',
    toolArgs: { command },
    toolUseId: id,
    ts: startedAt,
  });
  if (!result) return [call];
  return [call, event(`${id}-result`, { kind: 'tool_result', toolUseId: id, ...result })];
}

function process(overrides: Partial<AgentProcess> = {}): AgentProcess {
  return { pid: 1, name: 'vite', command: 'node vite', startedAt: 0, ports: [], ...overrides };
}

test('earlier commands are the finished ones, newest first, with how each ended', () => {
  const transcript = [
    ...run('build', 'npm run build', 1_000, { ts: 4_000 }),
    ...run('lint', 'npm run lint', 5_000, { ts: 6_000, isError: true }),
    ...run('dev', 'npm run dev', 7_000, { ts: 8_000 }),
    ...run('test', 'npm test', 9_000, { ts: 9_500, interrupted: true }),
    ...run('pending', 'sleep 30', 10_000),
    // The first dev server still runs, but this later run of it has ended.
    ...run('rerun', 'npm run dev', 11_000, { ts: 11_200, isError: true }),
  ];
  const stillServing = [process({ originCommand: '/bin/zsh -c npm run dev', startedAt: 7_500 })];

  assert.deepEqual(
    finishedCommands(transcript, stillServing).map(({ id, outcome, durationMs }) => ({
      id,
      outcome,
      durationMs,
    })),
    [
      { id: 'rerun', outcome: 'failed', durationMs: 200 },
      { id: 'test', outcome: 'interrupted', durationMs: 500 },
      { id: 'lint', outcome: 'failed', durationMs: 1_000 },
      { id: 'build', outcome: 'succeeded', durationMs: 3_000 },
    ],
  );
});

test('a process is titled by the command the agent typed into its shell', () => {
  assert.equal(
    commandTypedByAgent(process({ originCommand: '/bin/zsh -lc npm run dev' })),
    'npm run dev',
  );
  assert.equal(
    commandTypedByAgent(process({ originCommand: '/bin/fish --command=npm run dev' })),
    'npm run dev',
  );
  // A shell that exec'd its command leaves only the process to name it.
  assert.equal(commandTypedByAgent(process()), 'vite');
});

test('Droid watches a pull request until its latest news is that it merged or closed', () => {
  const url = (number: number) => `https://github.com/acme/api/pull/${String(number)}`;
  let state: typeof initialState = {
    ...initialState,
    sessions: {
      s1: {
        appSessionId: 's1',
        provider: 'droid',
        sessionPurpose: 'chat',
        interactionMode: 'auto',
        role: 'primary',
        title: 'Chat',
        goal: '',
        cwd: '/workspace',
        autonomy: 'off',
        phase: 'completed',
        features: [],
        tokensIn: 0,
        tokensOut: 0,
        contextTokens: 0,
        createdAt: 0,
        updatedAt: 0,
      },
    },
  };
  const watched = () => droidWatches(state, 's1').map((update) => update.number);
  const liveUpdate = (ts: number, number: number, change: PullRequestUpdate['change']) =>
    event(`pr-${String(ts)}`, {
      ts,
      kind: 'status',
      pullRequestUpdate: { url: url(number), number, change },
    });

  const history = adaptEvent({
    type: 'session.history',
    appSessionId: 's1',
    progress: [],
    transcripts: [],
    pullRequestUpdates: [
      { ts: 1, update: { url: url(30), number: 30, change: 'other' } },
      { ts: 2, update: { url: url(31), number: 31, change: 'comment' } },
    ],
  });
  assert.ok(history);
  state = reducer(state, history);
  assert.deepEqual(watched(), [30, 31]);

  state = reducer(state, {
    type: 'BATCH',
    actions: [
      { type: 'SESSION_TRANSCRIPT', event: { ...liveUpdate(3, 30, 'merged'), role: 'worker' } },
      { type: 'SESSION_TRANSCRIPT', event: liveUpdate(4, 31, 'closed') },
    ],
  });
  assert.deepEqual(watched(), [30]);
  state = { ...state, transcripts: {} };
  assert.deepEqual(watched(), [30]);
  const project = { ...state.sessions.s1, projectTools: 'lead-5' } as const;
  assert.deepEqual(droidWatches({ ...state, sessions: { s1: project } }, 's1'), []);

  // An older snapshot can finish loading after the live notice.
  state = reducer(state, history);
  assert.deepEqual(watched(), [30]);
  state = reducer(state, { type: 'SESSION_TRANSCRIPT', event: liveUpdate(5, 30, 'merged') });
  assert.deepEqual(watched(), []);
});
