import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialState, StaticStoreProvider } from '../hooks/useStore';
import { MessageFeed } from './MessageFeed';
import { buildFeed, sameFeedEvents, type FeedItem } from './chatFeed';
import { buildGroupedFeed, liveExecutionTurnStart, liveTurnStart } from './chatFeedTurns';
import { correlateResults, summarizeTools } from './transcript/rows';
import { splitScriptSteps } from './transcript/scriptCard';
import type { TranscriptEvent } from '@droidex/protocol';

let seq = 0;
function ev(extra: Partial<TranscriptEvent>): TranscriptEvent {
  return {
    id: `e${seq++}`,
    appSessionId: 'm',
    sourceSessionId: 'primary',
    role: 'primary',
    ts: seq,
    kind: 'text',
    ...extra,
  } as TranscriptEvent;
}

const userMsg = (text: string) => ev({ kind: 'text', author: 'user', text });
const asst = (text: string) => ev({ kind: 'text', text });
const grep = () => ev({ kind: 'tool_call', toolName: 'Grep', toolArgs: { pattern: 'x' } });
const read = () =>
  ev({ kind: 'tool_call', toolName: 'Read', toolArgs: { file_path: '/tmp/live.ts' } });

type Fold = Extract<FeedItem, { type: 'worked' }>;
const folds = (items: FeedItem[]) => items.filter((it): it is Fold => it.type === 'worked');
const compactFeed = (events: TranscriptEvent[], pending: boolean) =>
  buildGroupedFeed(events, pending, { foldLiveTurn: true });

test('compact folds a running turn into one counting fold above its latest note', () => {
  const events = [userMsg('fix it'), grep(), asst('first note'), grep(), asst('second note')];
  const stepsSince = [grep(), ev({ kind: 'thinking', text: 'next' })];
  const live = compactFeed([...events, ...stepsSince], true);
  assert.deepEqual(
    live.map((it) => it.type),
    ['message', 'worked', 'message'],
  );
  assert.equal(live[2].type === 'message' && live[2].event.text, 'second note');
  const [fold] = folds(live);
  assert.equal(typeof fold.runningSince, 'number');
  assert.deepEqual(
    fold.items.map((it) => it.type),
    ['tools', 'message', 'tools', 'tools', 'thinking'],
  );
  // The fold keeps its row when the turn settles, so an opened fold stays open.
  const [settledFold] = folds(compactFeed([...events, ...stepsSince, asst('done')], false));
  assert.equal(settledFold.key, fold.key);
  assert.equal(settledFold.runningSince, undefined);
  assert.equal(sameFeedEvents(fold, settledFold), false);
});

test('a steer stays inside the running turn: one fold keeps counting from its start', () => {
  const steer = ev({ kind: 'text', author: 'user', text: 'also check tests', steered: true });
  const events = [userMsg('fix it'), grep(), asst('found it'), steer, grep(), asst('ok')];
  const live = compactFeed(events, true);
  assert.deepEqual(
    folds(live).map((it) => it.runningSince !== undefined),
    [true],
  );
  // The running fold sits below the steer, right above the agent's next note.
  assert.deepEqual(
    live.map((it) => (it.type === 'message' ? it.event.text : it.type)),
    ['fix it', 'also check tests', 'worked', 'ok'],
  );
  assert.equal(folds(compactFeed(events, false)).length, 1);
});

test('history that opens at a steer shows the steer above the work it asked for', () => {
  const steer = ev({ kind: 'text', author: 'user', text: 'also check tests', steered: true });
  assert.deepEqual(
    compactFeed([steer, grep(), asst('ok')], false).map((it) =>
      it.type === 'message' ? it.event.text : it.type,
    ),
    ['also check tests', 'worked', 'ok'],
  );
});

test('compact shows a running turn as one Working fold and no second cue', () => {
  const events = [userMsg('go'), asst('Looking into it.'), grep()];
  const render = (density: 'compact' | 'balanced', pending: boolean) =>
    renderToStaticMarkup(createElement(MessageFeed, { events, pending, density }));
  const compact = render('compact', true);
  assert.match(compact, /Working/);
  assert.doesNotMatch(compact, /Worked|Running/);
  assert.match(compact, /Looking into it\./);
  // Other densities keep the running turn expanded under the usual cue.
  assert.doesNotMatch(render('balanced', true), /Working|Worked/);
  assert.match(render('compact', false), /Worked/);
});

test('compact keeps a compaction in progress out of the running fold', () => {
  const compacting = ev({ kind: 'status', text: 'Compacting conversation…' });
  const events = [userMsg('go'), grep(), asst('Looking into it.'), grep(), compacting];
  assert.deepEqual(
    compactFeed(events, true).map((it) => it.type),
    ['message', 'worked', 'message', 'status'],
  );
  const html = renderToStaticMarkup(
    createElement(MessageFeed, { events, pending: true, density: 'compact' }),
  );
  assert.match(html, /Compacting…/);
});

test('compact lets the running fold speak for a subagent poll', () => {
  const events = [
    userMsg('go'),
    ev({ kind: 'tool_call', toolName: 'Task', toolUseId: 't1', toolArgs: { subagent_type: 'x' } }),
    grep(),
    ev({
      kind: 'tool_call',
      toolName: 'TaskOutput',
      toolUseId: 'p1',
      toolArgs: { task_id: 'abc' },
      pollsChildSessionId: 'abc',
    }),
  ];
  const render = (density: 'compact' | 'balanced') =>
    renderToStaticMarkup(
      createElement(StaticStoreProvider, {
        state: initialState,
        dispatch: () => undefined,
        children: createElement(MessageFeed, {
          events,
          pending: true,
          density,
          onOpenChildSession: () => {},
          groupChildSessions: true,
        }),
      }),
    );
  assert.match(render('balanced'), /Checking subagents/);
  const compact = render('compact');
  assert.match(compact, /Working/);
  assert.doesNotMatch(compact, /Checking subagents/);
});

test('settled turn rows never shimmer while the session is live on a newer turn', () => {
  // A call whose turn was interrupted never receives its result: it stays
  // unpaired forever. Scoping sessionLive to the live turn keeps that history
  // still — before the scope, every such row shimmered for the session's life.
  const events = [
    userMsg('first'),
    grep(), // turn one's call, deliberately never answered
    userMsg('second'),
    read(), // the live turn's in-flight call
  ];
  const html = renderToStaticMarkup(
    createElement(MessageFeed, {
      events,
      items: buildFeed(events),
      pending: true,
      density: 'balanced',
    }),
  );
  // Both rows render (non-vacuous), but only the live turn's may shimmer.
  assert.equal(
    (html.match(/>(?:Searching|Searched|Reading|Read)</g) ?? []).length,
    2,
    'both rows render',
  );
  assert.equal(html.match(/shimmer-text[^>]*>Searching</g)?.length ?? 0, 0);
  assert.equal(html.match(/shimmer-text[^>]*>Reading</g)?.length ?? 0, 1);
});

test('a user model switch opens a visual turn without settling the generation in flight', () => {
  const items = buildFeed([
    userMsg('first'),
    grep(),
    ev({
      kind: 'status',
      text: 'Model switched: old → new',
      modelSwitch: { from: 'old', to: 'new' },
    }),
  ]);
  assert.equal(liveTurnStart(items), 3);
  assert.equal(liveExecutionTurnStart(items), 1);
});

test('a blank reply left behind the answer never takes its place', () => {
  const replies = (events: TranscriptEvent[], pending: boolean) =>
    compactFeed(events, pending).flatMap((it) =>
      it.type === 'message' && it.event.author !== 'user' ? [it.event.text] : [],
    );
  const turn = [userMsg('ship it'), grep(), asst('Pushed the fix.'), read(), asst('')];
  assert.deepEqual(replies(turn, false), ['Pushed the fix.']);
  // Steered past while the plan was still being updated.
  const steer = ev({ kind: 'text', author: 'user', text: 'done yet?', steered: true });
  assert.deepEqual(replies([...turn, steer, grep()], true), ['Pushed the fix.']);
  // Between two halves of one answer, it joins them instead of splitting them.
  const split = [userMsg('ship it'), grep(), asst('Pushed'), asst(' '), asst(' the fix.')];
  assert.equal(replies(split, false).length, 1);
});

test('a running fold names the step it ends on until a note follows it', () => {
  const step = (events: TranscriptEvent[]) => folds(compactFeed(events, true)).at(-1)?.step;
  assert.equal(step([userMsg('go'), read()]), 'Reading files');
  const image = ev({ kind: 'tool_call', toolName: 'view_image', toolArgs: { path: '/tmp/a.png' } });
  assert.equal(step([userMsg('go'), image]), 'Viewing an image');
  assert.equal(step([userMsg('go'), read(), ev({ kind: 'thinking', text: 'hm' })]), 'Thinking');
  assert.equal(step([userMsg('go'), read(), asst('Found it.')]), undefined);
  const comment = ev({
    kind: 'tool_call',
    toolName: 'mcp__github__create_comment',
    toolArgs: { query: 'x' },
  });
  assert.equal(step([userMsg('go'), comment]), 'Using a tool');
  const scriptCall = ev({
    kind: 'tool_call',
    toolName: 'Script',
    toolArgs: { script: '// Read configs\nawait tools.Read({ file_path: "/a" });' },
  });
  assert.equal(step([userMsg('go'), scriptCall]), 'Running a script');
  const waitCall = ev({
    kind: 'tool_call',
    toolName: 'WaitForScript',
    toolArgs: { toolCallId: 'c1', action: 'wait' },
  });
  assert.equal(step([userMsg('go'), waitCall]), 'Waiting for a script');
  const statusCall = ev({
    kind: 'tool_call',
    toolName: 'WaitForScript',
    toolArgs: { toolCallId: 'c1', action: 'status' },
  });
  assert.equal(step([userMsg('go'), statusCall]), 'Checking a script');
  const killCall = ev({
    kind: 'tool_call',
    toolName: 'WaitForScript',
    toolArgs: { toolCallId: 'c1', action: 'kill' },
  });
  assert.equal(step([userMsg('go'), killCall]), 'Stopping a script');
});

test('a script row folds in the steps it ran and keeps its source behind a toggle', () => {
  const scriptCall = ev({
    kind: 'tool_call',
    toolUseId: 's1',
    toolName: 'Script',
    toolArgs: { script: '// Check package versions\nconst x = "ok";' },
  });
  const stepCall = ev({
    kind: 'tool_call',
    toolUseId: 's1-step-1',
    parentToolUseId: 's1',
    toolName: 'Execute',
    toolArgs: { summary: 'Read the lockfile', command: 'cat package-lock.json' },
  });
  const stepResult = ev({ kind: 'tool_result', toolUseId: 's1-step-1', text: '{}' });
  const scriptResult = ev({
    kind: 'tool_result',
    toolUseId: 's1',
    text: 'done',
  });
  const events = [userMsg('check configs'), scriptCall, stepCall, stepResult, scriptResult];
  const detailed = renderToStaticMarkup(
    createElement(MessageFeed, {
      events,
      items: buildFeed(events),
      pending: false,
      density: 'detailed',
    }),
  );
  assert.match(detailed, /Ran script/);
  assert.match(detailed, /Check package versions/);
  assert.match(detailed, /Read the lockfile/);
  assert.match(detailed, />1 step</);
  assert.match(detailed, />Script</);
  assert.doesNotMatch(detailed, /cat package-lock\.json/, 'a step is not a command row of its own');
  assert.doesNotMatch(detailed, /\{&quot;script&quot;/);
  assert.equal(summarizeTools([scriptCall, stepCall, stepResult], false).label, 'Ran 1 script');
  assert.equal(summarizeTools([scriptCall], true).label, 'Running 1 script');
  assert.equal(summarizeTools([read(), scriptCall], false).label, 'Explored tmp/live.ts, 1 script');
});

test('a script keeps its steps across thinking and edits between them', () => {
  const scriptCall = ev({
    kind: 'tool_call',
    toolUseId: 's2',
    toolName: 'Script',
    toolArgs: { script: '// Tidy' },
  });
  const step = (id: string, toolName: string, toolArgs: unknown) => [
    ev({ kind: 'tool_call', toolUseId: id, parentToolUseId: 's2', toolName, toolArgs }),
    ev({ kind: 'tool_result', toolUseId: id, text: 'ok' }),
  ];
  const events = [
    userMsg('tidy'),
    scriptCall,
    ...step('a', 'Read', { file_path: '/a.ts' }),
    ev({ kind: 'thinking', text: 'Next the edit.' }),
    ...step('b', 'Edit', { file_path: '/a.ts', old_string: 'x', new_string: 'y' }),
    ...step('c', 'Read', { file_path: '/b.ts' }),
    ev({ kind: 'tool_result', toolUseId: 's2', text: 'done' }),
  ];
  const feed = buildFeed(events);
  const tools = feed.filter((item) => item.type === 'tools');
  assert.equal(tools.length, 1);
  assert.equal(tools[0].type === 'tools' && tools[0].events.length, 6);
  assert.ok(
    feed.some((item) => item.type === 'diff'),
    'an edit the script made keeps its own diff',
  );
});

test('a step result stays with its own call when a later call reuses the id', () => {
  const scriptCall = ev({ kind: 'tool_call', toolUseId: 's3', toolName: 'Script', toolArgs: {} });
  const stepCall = ev({
    kind: 'tool_call',
    toolUseId: 'r',
    parentToolUseId: 's3',
    toolName: 'Execute',
    toolArgs: { command: 'echo one' },
  });
  const first = ev({ kind: 'tool_result', toolUseId: 'r', text: 'FIRST' });
  const later = ev({
    kind: 'tool_call',
    toolUseId: 'r',
    toolName: 'Execute',
    toolArgs: { command: 'echo two' },
  });
  const second = ev({ kind: 'tool_result', toolUseId: 'r', text: 'SECOND' });
  const feed = buildFeed([userMsg('a'), scriptCall, stepCall, first, userMsg('b'), later, second]);
  const groups = feed.flatMap((item) => (item.type === 'tools' ? [item.events] : []));
  assert.equal(groups.length, 2);
  assert.ok(groups[0].includes(first) && !groups[0].includes(second));
  assert.ok(groups[1].includes(later) && groups[1].includes(second));
  // In one group, and with the script's own id reused by a later script.
  const sameGroup = splitScriptSteps([scriptCall, stepCall, first, later, second]);
  assert.equal(sameGroup.stepsOf.get(scriptCall)?.[0].result, first);
  assert.ok(sameGroup.shown.includes(second));
  const again = ev({ kind: 'tool_call', toolUseId: 's3', toolName: 'Script', toolArgs: {} });
  const againStep = ev({
    kind: 'tool_call',
    toolUseId: 'r2',
    parentToolUseId: 's3',
    toolName: 'Execute',
    toolArgs: {},
  });
  const twice = splitScriptSteps([scriptCall, stepCall, first, again, againStep]);
  assert.deepEqual(
    twice.stepsOf.get(scriptCall)?.map((step) => step.call),
    [stepCall],
  );
  assert.deepEqual(
    twice.stepsOf.get(again)?.map((step) => step.call),
    [againStep],
  );
  // A worker's command reusing a lead step's id, with a thinking row between.
  const workerCall = ev({
    kind: 'tool_call',
    sourceSessionId: 'worker',
    toolUseId: 'r',
    toolName: 'Execute',
    toolArgs: { command: 'echo worker' },
  });
  const workerResult = ev({ kind: 'tool_result', sourceSessionId: 'worker', toolUseId: 'r' });
  const leadResult = ev({ kind: 'tool_result', toolUseId: 'r', text: 'LEAD' });
  const mixed = buildFeed([
    scriptCall,
    stepCall,
    ev({ kind: 'thinking', text: 'Meanwhile.' }),
    workerCall,
    workerResult,
    leadResult,
  ]).flatMap((item) => (item.type === 'tools' ? [item.events] : []));
  assert.ok(mixed[0].includes(leadResult) && !mixed[0].includes(workerResult));
  assert.ok(mixed[1].includes(workerCall) && !mixed[1].includes(leadResult));
  // Two scripts reusing an outer id in one group each keep their own output.
  const out1 = ev({ kind: 'tool_result', toolUseId: 's3', text: 'ONE' });
  const out2 = ev({ kind: 'tool_result', toolUseId: 's3', text: 'TWO' });
  const { resultByCall } = correlateResults([scriptCall, out1, again, out2]);
  assert.equal(resultByCall.get(scriptCall), out1);
  assert.equal(resultByCall.get(again), out2);
});

test('image reads count distinct pictures and keep mixed or failed reads out of Viewed', () => {
  const image = (path: string) =>
    ev({ kind: 'tool_call', toolName: 'view_image', toolArgs: { path } });
  const first = image('/tmp/one.png');
  const second = image('/tmp/two.JPG');
  assert.equal(summarizeTools([first], true).label, 'Viewing 1 image');
  assert.doesNotMatch(
    summarizeTools([first, ev({ kind: 'tool_result', interrupted: true })]).label,
    /Viewed/,
  );
  const done = ev({ kind: 'tool_result' });
  assert.equal(summarizeTools([first, second, first, done, done, done]).label, 'Viewed 2 images');
  assert.doesNotMatch(
    summarizeTools([first, second, done]).label,
    /Viewed/,
    'one answer is not two',
  );
  assert.doesNotMatch(summarizeTools([first]).label, /Viewed/, 'a stopped read is not seen');
  assert.equal(summarizeTools([first, read()]).label, 'Explored 2 files');
  assert.doesNotMatch(
    summarizeTools([first, ev({ kind: 'tool_result', isError: true })]).label,
    /Viewed/,
  );
});
