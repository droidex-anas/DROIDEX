import { createProbeContainer } from '../../lib/domShim';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, Fragment } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import type { TranscriptEvent } from '@droidex/protocol';
import { renderToolEvents } from './rows';

let seq = 0;
function pair(toolName: string, toolArgs: unknown, text: string, isError = false) {
  seq++;
  const base = { appSessionId: 'lead', sourceSessionId: 'lead', role: 'primary', ts: seq };
  const id = `u${String(seq)}`;
  return [
    { ...base, id: `c${String(seq)}`, kind: 'tool_call', toolUseId: id, toolName, toolArgs },
    { ...base, id: `r${String(seq)}`, kind: 'tool_result', toolUseId: id, text, isError },
  ] as TranscriptEvent[];
}

const start = (task: string, failed = false) =>
  pair(
    'droidex-project___start_agent',
    { task },
    failed ? 'No capacity' : '{"state":"running"}',
    failed,
  );

const tree = (events: TranscriptEvent[], live = false) =>
  createElement(Fragment, null, ...renderToolEvents(events, live));
const html = (events: TranscriptEvent[], live = false) => renderToStaticMarkup(tree(events, live));

const SUMMARY = /Started a worker on T1, T2, T3, T4/;

test('more than three settled actions in a row fold behind one line; three stay rows', () => {
  const four = html([...start('T1'), ...start('T2'), ...start('T3'), ...start('T4')]);
  assert.match(four, SUMMARY);
  assert.match(four, /aria-expanded="false"/);

  const three = html([...start('T1'), ...start('T2'), ...start('T3')]);
  assert.doesNotMatch(three, /T1, T2/);
  assert.equal(three.match(/Started a worker on/g)?.length, 3);
});

test('a failed or running call in a folded run stays in view', () => {
  const failed = html([
    ...start('T1'),
    ...start('T2'),
    ...start('T5', true),
    ...start('T3'),
    ...start('T4'),
  ]);
  assert.match(failed, SUMMARY);
  assert.match(failed, /Didn&#x27;t start a worker on/);

  const running = pair('droidex-project___start_agent', { task: 'T5' }, '')[0];
  const live = html(
    [...start('T1'), ...start('T2'), ...start('T3'), ...start('T4'), running],
    true,
  );
  assert.match(live, SUMMARY);
  assert.match(live, /Starting a worker on/);
});

test('a run of different actions folds under a count of its steps', () => {
  const out = html([
    ...start('T1'),
    ...pair('droidex-project___resolve_task', { task: 'T1' }, '{}'),
    ...start('T2'),
    ...pair('droidex-project___resolve_task', { task: 'T2' }, '{}'),
  ]);
  assert.match(out, /Took 4 steps/);
});

type ShimNode = {
  childNodes: ShimNode[];
  parentNode: ShimNode | null;
  textContent: string;
} & Record<string, unknown>;

function findAll(node: ShimNode, match: (node: ShimNode) => boolean): ShimNode[] {
  return [...(match(node) ? [node] : []), ...node.childNodes.flatMap((n) => findAll(n, match))];
}

const attr = (node: ShimNode, name: string) =>
  (node.attributes as Map<string, string> | undefined)?.get(name);

test('a run folds as its last call settles without remounting a row, and opens on click', () => {
  const container = createProbeContainer() as unknown as ShimNode;
  const root = createRoot(container as never);
  const settled = [...start('T1'), ...start('T2'), ...start('T3')];
  const [lastCall, lastResult] = start('T4');
  const rowsOf = () => findAll(container, (n) => /tool-run-row/.test(attr(n, 'class') ?? ''));

  flushSync(() => {
    root.render(tree([...settled, lastCall], true));
  });
  const before = rowsOf();
  assert.equal(before.length, 4);
  assert.doesNotMatch(container.textContent, SUMMARY);

  flushSync(() => {
    root.render(tree([...settled, lastCall, lastResult], true));
  });
  assert.match(container.textContent, SUMMARY);
  const after = rowsOf();
  assert.equal(after.length, 4);
  after.forEach((row, index) => {
    assert.equal(row, before[index]);
  });
  // Each row sits in its own Expand, two levels up.
  const hidden = () =>
    rowsOf().filter((row) => attr(row.parentNode?.parentNode as ShimNode, 'aria-hidden') === 'true')
      .length;
  assert.equal(hidden(), 4);

  const [toggle] = findAll(container, (n) => attr(n, 'aria-expanded') === 'false');
  const propsKey = Object.keys(toggle).find((key) => key.startsWith('__reactProps$')) ?? '';
  const props = toggle[propsKey] as { onClick: () => void };
  flushSync(() => {
    props.onClick();
  });
  assert.equal(attr(toggle, 'aria-expanded'), 'true');
  assert.equal(hidden(), 0);
  flushSync(() => {
    root.unmount();
  });
});

function orphanResult(text: string): TranscriptEvent {
  return {
    id: 'r-orphan',
    appSessionId: 'lead',
    sourceSessionId: 'lead',
    role: 'primary',
    ts: 0,
    kind: 'tool_result',
    toolUseId: 'gone',
    text,
  } as TranscriptEvent;
}

test('a structured result whose call is out of view reads as labelled fields', async () => {
  const { prelude } = await prerender(tree([orphanResult('{"task":"T1","status":"done"}')]));
  const out = await new Response(prelude).text();
  assert.match(out, />Task</);
  assert.match(out, />T1</);
  assert.match(out, />Status</);
  assert.match(out, />done</);
  assert.doesNotMatch(out, /[{}]|&quot;/);
});

test('a plain-text result whose call is out of view shows at once', () => {
  assert.match(html([orphanResult('All 12 checks passed')]), /All 12 checks passed/);
});
