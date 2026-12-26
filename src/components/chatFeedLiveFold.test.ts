import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialState, StaticStoreProvider } from '../hooks/useStore';
import { MessageFeed } from './MessageFeed';
import { buildFeed } from './chatFeed';
import { correlateResults } from './transcript/rows';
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
const grep = () => ev({ kind: 'tool_call', toolName: 'Grep', toolArgs: { pattern: 'x' } });
const read = () =>
  ev({ kind: 'tool_call', toolName: 'Read', toolArgs: { file_path: '/tmp/live.ts' } });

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
