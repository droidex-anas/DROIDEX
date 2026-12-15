import test from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptEvent } from '@droidex/protocol';
import { leadConversation, pullRequestChange, workerWake } from './leadConversation';

const QUESTION = '3f2a9c4e-1b7d-4e55-9a60-0c8d7e6f5a41';

let next = 0;
function event(fields: Partial<TranscriptEvent>): TranscriptEvent {
  next += 1;
  return {
    id: `e${String(next)}`,
    appSessionId: 'lead',
    sourceSessionId: 'lead',
    role: 'primary',
    kind: 'text',
    ts: next,
    ...fields,
  };
}

// Written as the sidecar's wakePrompt heads a worker's section.
const wake = (id: string, body: string) =>
  event({
    author: 'user',
    text: `From DROIDEX, not the user: your Project woke you.\n\nA worker reported (wake ${id}):\n${body}\n`,
  });

function call(tool: string, args: Record<string, unknown>, result?: string, isError = false) {
  const toolUseId = `use-${String(next + 1)}`;
  const shown = event({
    kind: 'tool_call',
    toolName: `droidex-project___${tool}`,
    toolArgs: args,
    toolUseId,
  });
  if (result === undefined) return [shown];
  return [shown, event({ kind: 'tool_result', toolUseId, text: result, isError })];
}

test("a worker's wake reads as its report or its question, without the lead's instructions", () => {
  // Written exactly as ProjectService.report, workerTools.ask and ProjectRuntime write them.
  assert.deepEqual(workerWake('T1 (W2, tester, Codex) reported done: T1 done\nHI'), {
    kind: 'report',
    taskId: 'T1',
    workerId: 'W2',
    status: 'done',
    message: 'T1 done\nHI',
  });
  assert.deepEqual(
    workerWake(`T1 (W2, tester, Codex) choice (request ${QUESTION}): Which port?\n- 3000\n- 8080`),
    {
      kind: 'question',
      taskId: 'T1',
      workerId: 'W2',
      requestId: QUESTION,
      question: 'Which port?',
      options: ['3000', '8080'],
      permission: false,
    },
  );
  assert.deepEqual(
    workerWake(
      'T1 (W2) is asking for permission (req-1): Run npm test\nCheck list_agents and reply with answer_agent.',
    ),
    {
      kind: 'question',
      taskId: 'T1',
      workerId: 'W2',
      requestId: 'req-1',
      question: 'Run npm test',
      options: [],
      permission: true,
    },
  );
  assert.equal(workerWake('The draft is in tasks/T1.'), undefined);
});

test("the lead's answer joins the question it names, and only an answer that went through", () => {
  const failed = call(
    'answer_agent',
    { task: 'T1', request_id: QUESTION, option: '3000' },
    'No.',
    true,
  );
  const answered = call(
    'answer_agent',
    { task: 'T1', request_id: QUESTION, option: '8080' },
    '{"kind":"question"}',
  );
  const events = [
    wake(
      '00000001-0000-4000-8000-000000000001',
      'T1 (W2, tester, Codex) reported working: Half way',
    ),
    wake(
      '00000002-0000-4000-8000-000000000002',
      `T1 (W2, tester, Codex) choice (request ${QUESTION}): Which port?`,
    ),
    ...failed,
    ...answered,
    wake('00000003-0000-4000-8000-000000000003', 'T1 (W2, tester, Codex) reported done: Done'),
  ];
  const read = leadConversation(events);
  assert.equal(read.answers.get(QUESTION)?.call, answered[0]);
  // The failed try stays in the chat as the step that did not happen.
  assert.deepEqual(
    [...read.answersShown],
    answered.map(({ id }) => id),
  );
  assert.equal(read.latestReports.get('W2'), '00000003-0000-4000-8000-000000000003');
});

test('a question the lead puts to the user leads to where it waits', () => {
  const read = leadConversation([
    wake(
      '00000001-0000-4000-8000-000000000001',
      `T1 (W2, tester, Codex) choice (request ${QUESTION}): Which port?`,
    ),
    ...call(
      'ask_user',
      { task: 'T1', question: 'Which port?', options: ['3000', '8080'] },
      '{"waiting_id":"q-1"}',
    ),
  ]);
  assert.equal(read.passed.get(QUESTION), 'q-1');
  assert.equal(read.answers.size, 0);
});

test("a watched pull request's change reads in words, with the lead's note apart", () => {
  // Written as ProjectWakeQueue.changes and ProjectService.firePullRequestWake write it.
  const url = 'https://github.com/acme/api/pull/12';
  assert.deepEqual(
    pullRequestChange(
      `${url}: checks failed; review decision is now CHANGES_REQUESTED. (Merge once (both) pass.)`,
    ),
    {
      url,
      number: '12',
      changes: [
        { said: 'checks failed', warn: true },
        { said: 'changes requested', warn: true },
      ],
      note: 'Merge once (both) pass.',
    },
  );
  assert.deepEqual(pullRequestChange(`${url}: merged.`)?.changes, [
    { said: 'merged', warn: false },
  ]);
  assert.deepEqual(pullRequestChange(`${url}: something new.`)?.changes, [
    { said: 'something new', warn: false },
  ]);
});
