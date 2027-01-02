import { ProjectTranscript } from './projectTranscript';
import { projectTranscriptFor } from '../../features/projects/projectTranscript';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectView, TranscriptEvent } from '@droidex/protocol';
import { FeedItemView } from '../chat';
import { buildFeed } from '../chatFeed';
import { groupTurns } from '../chatFeedTurns';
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
const start = (args: object, failed: boolean) =>
  pair('droidex-project__start_agent', { task: 'T1', ...args }, 'said', failed);

test('a failed call that its retry recovered shows only the retry', () => {
  const events = [
    ...pair('droidex-project___read_handoff', { task: 'T1' }, 'busy', true),
    ...handoff('T1'),
  ];
  const out = html(events);
  assert.doesNotMatch(out, /Couldn/);
  assert.equal(out.match(/>[^<>]*handoff[^<>]*</gi)?.length, 1);

  // While the retry is still running, the failure is not final either.
  const inFlight = [
    ...pair('droidex-project___read_handoff', { task: 'T1' }, 'busy', true),
    pair('droidex-project___read_handoff', { task: 'T1' }, '')[0],
  ];
  assert.doesNotMatch(html(inFlight, true), /Couldn/);

  // A retry that also failed leaves both failures standing.
  const twice = [
    ...pair('droidex-project___read_handoff', { task: 'T1' }, 'busy', true),
    ...pair('droidex-project___read_handoff', { task: 'T1' }, 'busy', true),
  ];
  assert.equal(html(twice).match(/Couldn/g)?.length, 2);
});

test('a command on another PC says what became of it, never a PC or an end it does not know', () => {
  const run = (answer: object, pc?: string) =>
    pair('mcp__droidex-sessions__run_on', { command: 'npm test', pc }, JSON.stringify(answer));
  const said = (events: TranscriptEvent[], live = false) =>
    html(events, live)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const ended = { pc: 'Linux PC', status: 'finished', notSentCount: 1 };
  const failed = run({ ...ended, exitCode: 1 });
  assert.equal(
    said(run({ ...ended, exitCode: 0 })),
    'Ran npm test on Linux PC · 1 private file stayed here',
  );
  assert.equal(said(run({ pc: 'Linux PC', status: 'running' })), 'Started npm test on Linux PC');
  // An id is no name, and the answer that has the name is still to come.
  assert.equal(said(run({}, 'a'.repeat(43)).slice(0, 1), true), 'Running npm test on another PC');
  // It wears the mark of a failed command, though its call got through.
  assert.match(html(failed), /<svg[^]*Ran/);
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
  assert.match(html(otherWorker), /Couldn/);

  // Two calls sent side by side: the second did not see the first fail.
  const [failedCall, failedResult] = pair(
    'droidex-project___read_handoff',
    { task: 'T1' },
    'busy',
    true,
  );
  const [okCall, okResult] = handoff('T1');
  assert.match(html([failedCall, okCall, failedResult, okResult]), /Couldn/);
});

test('a different input is a different call, never a retry of a failure', () => {
  const watch = (mode: string, failed: boolean) =>
    pair(
      'mcp__droidex-sessions__pr_watch_set',
      { mode, pr: 9 },
      failed ? 'Not allowed' : '{"watches":[]}',
      failed,
    );
  // Turning the watch off does not hide that turning it on failed.
  assert.match(
    html([...watch('fix', true), ...watch('off', false)]),
    /Didn&#x27;t turn on Auto-fix/,
  );
  // The same request again, keys in another order, is a retry.
  const reordered = [
    ...pair('mcp__droidex-sessions__pr_watch_set', { mode: 'fix', pr: 9 }, 'busy', true),
    ...pair('mcp__droidex-sessions__pr_watch_set', { pr: 9, mode: 'fix' }, '{"watches":[]}'),
  ];
  assert.doesNotMatch(html(reordered), /Didn/);
});

test('a lookup that fails stays in its run, in view, so settling never remounts it', () => {
  const failed = pair('droidex-project___list_agents', {}, 'busy', true);
  const events = [...agents(), ...handoff('T1'), ...agents(), ...handoff('T2'), ...failed];
  assert.equal(renderToolEvents(events).length, 1);
  const out = html(events);
  assert.match(out, /Checked on the workers twice, read 2 handoffs/);
  assert.match(out, /Couldn/);
});

test('in a Project, a tool that got through later hides its failures, and one that stood says why', () => {
  const steps = (events: TranscriptEvent[]) =>
    renderToStaticMarkup(
      createElement(
        ProjectTranscript.Provider,
        { value: projectTranscript },
        createElement(FeedItemView, { item: { type: 'tools', key: 'steps', events }, live: false }),
      ),
    );
  const plan = (text: string, failed = false) =>
    pair(
      'droidex-project___update_plan',
      { plan: text },
      failed ? `tasks.0.id: ${text}` : '{}',
      failed,
    );
  const retried = steps([...plan('Too long', true), ...plan('Use T1', true), ...plan('ok')]);
  assert.doesNotMatch(retried, /Couldn|tasks\.0/);
  assert.match(retried, /Updated the plan/);

  const stood = steps(
    pair(
      'droidex-project___start_agent',
      { task: 'T1' },
      'A thread worktree can only be created for a Git repository.',
      true,
    ),
  );
  assert.match(
    stood,
    /Couldn&#x27;t start Schema<\/span><span[^>]*>this Project has no Git repository yet</,
  );
  assert.doesNotMatch(stood, />Error</);

  // Loading the Project's own tools is not a step the user reads.
  const load = pair('ToolSearch', { query: 'select:droidex-project___report' }, 'Loaded 1 tool(s)');
  assert.equal(steps(load), '');
  assert.match(
    steps(pair('ToolSearch', { query: 'select:droidex-project___report' }, 'Refused.', true)),
    /Couldn&#x27;t load the Project tools/,
  );
  assert.match(
    steps(pair('ToolSearch', { query: 'select:droidex-project___report,Read,Edit' }, 'Loaded.')),
    /Loaded Read, Edit/,
  );
});

test('in a Project, a script that failed on a call a later script got through is hidden with it', () => {
  const refusal =
    'Invalid arguments: /context must match pattern "^[\\s\\S]{0,800}$"\n\nPlease retry.';
  const startInScript = (error?: string) => {
    const failed = error !== undefined;
    const [script, scriptResult] = pair(
      'Script',
      { script: "await tools.mcp.droidex_project.start_agent({ task: 'T1' });" },
      failed
        ? `[Script failed · after call 1 (droidex-project__start_agent)]\n${JSON.stringify({ status: 'failed', error })}`
        : '[Script completed]',
      failed,
    );
    const [start, startResult] = pair(
      'droidex-project__start_agent',
      { task: 'T1', worker: 'W1', title: 'Fix findings' },
      failed ? refusal : '{"state":"working"}',
      failed,
    );
    return [
      script,
      { ...start, parentToolUseId: script.toolUseId },
      startResult,
      scriptResult,
    ] as TranscriptEvent[];
  };
  const refused = startInScript(`Error: tools.mcp.droidex_project.start_agent: ${refusal}`);
  const accepted = startInScript();
  assert.deepEqual(projectTranscript.visibleEvents([...refused, ...accepted], false), accepted);
  assert.deepEqual(projectTranscript.visibleEvents(refused, false), refused);

  // The lead thinks before it retries, which ends the tool run the failure is in.
  const plan = (failed: boolean) => pair('droidex-project__update_plan', {}, 'said', failed);
  const thought = {
    ...refused[0],
    id: 'thought',
    kind: 'thinking',
    text: 'Shorten the context.',
    toolUseId: undefined,
  } as TranscriptEvent;
  const turn = groupTurns(
    buildFeed([
      ...plan(true),
      thought,
      ...plan(false),
      ...refused,
      { ...thought, id: 'again' },
      ...accepted,
    ]),
    false,
    undefined,
    false,
    {
      project: projectTranscript,
    },
  );
  const feed = renderToStaticMarkup(
    createElement(
      ProjectTranscript.Provider,
      { value: projectTranscript },
      ...turn
        .flatMap((item) => (item.type === 'worked' ? item.items : [item]))
        .map((item) => createElement(FeedItemView, { key: item.key, item, live: false })),
    ),
  );
  assert.match(feed, /Fix findings|Schema/);
  assert.doesNotMatch(feed, /Couldn/);

  // A script that caught the refusal and then failed on its own still says so.
  const crashed = startInScript('ReferenceError: nope is not defined');
  assert.deepEqual(projectTranscript.visibleEvents([...crashed, ...accepted], false), [
    crashed[0],
    crashed[3],
    ...accepted,
  ]);
});

test('in a Project, a refused review stays when a builder starts on the same task', () => {
  const refused = start({ review_of: 'W1' }, true);
  const builder = start({ role: 'builder' }, false);
  const reviewer = start({ review_of: 'W1', role: 'reviewer' }, false);
  assert.deepEqual(projectTranscript.visibleEvents([...refused, ...builder], false), [
    ...refused,
    ...builder,
  ]);
  assert.deepEqual(projectTranscript.visibleEvents([...refused, ...reviewer], false), reviewer);
});

test('in a Project, a restart refused for its title is hidden once a shorter one gets through', () => {
  const long = { title: 'Fix the Send report binding race' };
  const short = { title: 'Fix report binding' };
  const restarted = start({ worker: 'W1', ...short }, false);
  assert.deepEqual(
    projectTranscript.visibleEvents(
      [...start({ worker: 'W1', ...long }, true), ...restarted],
      false,
    ),
    restarted,
  );
  // A new worker refused for its role comes back with another, under the same title.
  const builder = start({ role: 'builder', ...short }, false);
  assert.deepEqual(
    projectTranscript.visibleEvents(
      [...start({ review_of: 'W1', role: 'builder', ...short }, true), ...builder],
      false,
    ),
    builder,
  );
  // Two new workers on one task are told apart by their titles alone.
  const both = [...start(long, true), ...start(short, false)];
  assert.deepEqual(projectTranscript.visibleEvents(both, false), both);
});
