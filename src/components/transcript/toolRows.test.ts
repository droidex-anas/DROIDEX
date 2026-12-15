import { ProjectTranscript } from './projectTranscript';
import { projectTranscriptFor } from '../../features/projects/projectTranscript';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectView, TranscriptEvent } from '@droidex/protocol';
import { renderToolEvents } from './rows';

const projectTranscript = projectTranscriptFor({
  id: 'p',
  lead: { provider: 'droid' },
  tasks: [{ id: 'T1', title: 'Schema' }],
} as unknown as ProjectView);

let seq = 0;
function pair(
  toolName: string,
  toolArgs: unknown,
  text: string,
  isError = false,
): TranscriptEvent[] {
  seq++;
  const base = { appSessionId: 'lead', sourceSessionId: 'lead', role: 'primary', ts: seq };
  return [
    {
      ...base,
      id: `c${String(seq)}`,
      kind: 'tool_call',
      toolUseId: `u${String(seq)}`,
      toolName,
      toolArgs,
    },
    {
      ...base,
      id: `r${String(seq)}`,
      kind: 'tool_result',
      toolUseId: `u${String(seq)}`,
      text,
      isError,
    },
  ] as TranscriptEvent[];
}

const html = (events: TranscriptEvent[], live = false) =>
  renderToStaticMarkup(
    createElement(
      ProjectTranscript.Provider,
      { value: projectTranscript },
      ...renderToolEvents(events, live),
    ),
  );

const agents = () => pair('droidex-project___list_agents', {}, '{"tasks":[]}');
const handoff = (task: string) =>
  pair('droidex-project___read_handoff', { task }, JSON.stringify({ task, content: 'ok' }));

test('more than three lookups in a row fold into one line; three stay as rows', () => {
  const folded = html([...agents(), ...handoff('T1'), ...agents(), ...handoff('T2')]);
  assert.match(folded, /Checked on the workers twice, read 2 handoffs/);

  const three = html([...agents(), ...handoff('T1'), ...agents()]);
  assert.doesNotMatch(three, /twice/);
});

test('a milestone or a failure breaks a run of lookups and stays visible', () => {
  const events = [
    ...agents(),
    ...agents(),
    ...pair('droidex-project___start_agent', { task: 'T1' }, 'nope', true),
    ...agents(),
    ...agents(),
  ];
  const out = html(events);
  assert.match(out, /Didn&#x27;t start/);
  assert.doesNotMatch(out, /twice/);
});

test('a failed call that its retry recovered shows only the retry', () => {
  const events = [
    ...pair('droidex-project___read_handoff', { task: 'T1' }, 'busy', true),
    ...handoff('T1'),
  ];
  const out = html(events);
  assert.doesNotMatch(out, /Didn/);
  assert.equal(out.match(/handoff/gi)?.length, 1);

  // While the retry is still running, the failure is not final either.
  const inFlight = [
    ...pair('droidex-project___read_handoff', { task: 'T1' }, 'busy', true),
    pair('droidex-project___read_handoff', { task: 'T1' }, '')[0],
  ];
  assert.doesNotMatch(html(inFlight, true), /Didn/);

  // A retry that also failed leaves both failures standing.
  const twice = [
    ...pair('droidex-project___read_handoff', { task: 'T1' }, 'busy', true),
    ...pair('droidex-project___read_handoff', { task: 'T1' }, 'busy', true),
  ];
  assert.equal(html(twice).match(/Didn/g)?.length, 2);
});

test('a retry must name the same target and come after the failure answered', () => {
  // Another worker's handoff is not a retry of this one.
  const otherWorker = [
    ...pair('droidex-project___read_handoff', { task: 'T1', worker: 'W1' }, 'busy', true),
    ...pair(
      'droidex-project___read_handoff',
      { task: 'T1', worker: 'W2' },
      JSON.stringify({ task: 'T1', content: 'ok' }),
    ),
  ];
  assert.match(html(otherWorker), /Didn/);

  // Two calls sent side by side: the second did not see the first fail.
  const [failedCall, failedResult] = pair(
    'droidex-project___read_handoff',
    { task: 'T1' },
    'busy',
    true,
  );
  const [okCall, okResult] = handoff('T1');
  assert.match(html([failedCall, okCall, failedResult, okResult]), /Didn/);
});

test('a different input is a different call, never a retry of a failure', () => {
  const watch = (enabled: boolean, failed: boolean) =>
    pair(
      'mcp__droidex-sessions__pr_watch_set',
      { enabled, pr: 9 },
      failed ? 'Not allowed' : '{"watch":null}',
      failed,
    );
  // Turning the watch off does not hide that turning it on failed.
  assert.match(html([...watch(true, true), ...watch(false, false)]), /Didn&#x27;t enable/);
  // The same request again, keys in another order, is a retry.
  const reordered = [
    ...pair('mcp__droidex-sessions__pr_watch_set', { enabled: true, pr: 9 }, 'busy', true),
    ...pair('mcp__droidex-sessions__pr_watch_set', { pr: 9, enabled: true }, '{"watch":{}}'),
  ];
  assert.doesNotMatch(html(reordered), /Didn/);
});

test('a lookup still running already sits in its run, so settling never remounts it', () => {
  const running = pair('droidex-project___list_agents', {}, '')[0];
  const nodes = renderToolEvents([...agents(), ...handoff('T1'), ...agents(), running], true);
  assert.equal(nodes.length, 1);
  // Three settled lookups do not fold, and the running one stays in view.
  const out = html([...agents(), ...handoff('T1'), ...agents(), running], true);
  assert.doesNotMatch(out, /twice/);
  assert.match(out, /Checking on the workers/);
});

test('a lookup that fails stays in its run, in view, so settling never remounts it', () => {
  const failed = pair('droidex-project___list_agents', {}, 'busy', true);
  const events = [...agents(), ...handoff('T1'), ...agents(), ...handoff('T2'), ...failed];
  assert.equal(renderToolEvents(events).length, 1);
  const out = html(events);
  assert.match(out, /Checked on the workers twice, read 2 handoffs/);
  assert.match(out, /Didn/);
});

test('stopping a script is an action, not a wait that folds away', () => {
  const kill = () => pair('WaitForScript', { toolCallId: 'x', action: 'kill' }, 'killed');
  const out = html([...kill(), ...kill(), ...kill(), ...kill()]);
  assert.doesNotMatch(out, /Waited for a script/);
});
