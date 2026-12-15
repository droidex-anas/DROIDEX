import { ProjectTranscript } from './projectTranscript';
import { projectTranscriptFor } from '../../features/projects/projectTranscript';
import { createProbeContainer } from '../../lib/domShim';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import type { ProjectView, TranscriptEvent } from '@droidex/protocol';
import { renderToolEvents } from './rows';
import { ResultFields } from './toolDetail';

// The Project the transcript names its tasks from.
const projectTranscript = projectTranscriptFor({
  id: 'p',
  lead: { provider: 'droid' },
  tasks: [
    { id: 'T1', title: 'Schema' },
    { id: 'T2', title: 'Auth' },
    { id: 'T3', title: 'Docs' },
    { id: 'T4', title: 'Deploy' },
    { id: 'T5', title: 'Cleanup' },
  ],
} as unknown as ProjectView);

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
  createElement(
    ProjectTranscript.Provider,
    { value: projectTranscript },
    ...renderToolEvents(events, live),
  );
const html = (events: TranscriptEvent[], live = false) => renderToStaticMarkup(tree(events, live));

const SUMMARY = /Started Schema, Auth, Docs, Deploy/;

test('more than three settled actions in a row fold behind one line; three stay rows', () => {
  const four = html([...start('T1'), ...start('T2'), ...start('T3'), ...start('T4')]);
  assert.match(four, SUMMARY);
  assert.match(four, /aria-expanded="false"/);

  const three = html([...start('T1'), ...start('T2'), ...start('T3')]);
  assert.doesNotMatch(three, /Schema, Auth/);
  assert.equal(three.match(/>Started</g)?.length, 3);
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
  assert.match(failed, /Couldn&#x27;t start/);

  const running = pair('droidex-project___start_agent', { task: 'T5' }, '')[0];
  const live = html(
    [...start('T1'), ...start('T2'), ...start('T3'), ...start('T4'), running],
    true,
  );
  assert.match(live, SUMMARY);
  assert.match(live, /Starting/);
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

function orphanResult(text: string, isError = false): TranscriptEvent {
  return {
    id: 'r-orphan',
    appSessionId: 'lead',
    sourceSessionId: 'lead',
    role: 'primary',
    ts: 0,
    kind: 'tool_result',
    toolUseId: 'gone',
    text,
    isError,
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

const shell = (command: string, failed = false) =>
  pair('Execute', { command }, failed ? 'exit 1' : 'ok', failed);

test('settled commands fold like other calls; a failed one stays in view', () => {
  const four = html([
    ...shell('ls'),
    ...shell('pwd'),
    ...shell('npm test'),
    ...shell('git status'),
  ]);
  assert.match(four, /Ran 4 commands/);
  assert.match(four, /title="Ran 4 commands"/);

  const withFailure = html([
    ...shell('ls'),
    ...shell('pwd'),
    ...shell('npm run lint', true),
    ...shell('npm test'),
    ...shell('git status'),
  ]);
  assert.match(withFailure, /Ran 4 commands/);
  assert.match(withFailure, /npm run lint/);
});

test('a failed retry bringing its first attempt back keeps the rest of its run mounted', () => {
  const container = createProbeContainer() as unknown as ShimNode;
  const root = createRoot(container as never);
  const firstAttempt = start('T1', true);
  const [retryCall, retryResult] = start('T1', true);
  const other = pair('droidex-project___start_agent', { task: 'T2' }, '{"state":"running"}');
  const rowFor = (task: string) =>
    findAll(
      container,
      (n) => /tool-run-row/.test(attr(n, 'class') ?? '') && n.textContent.includes(task),
    ).at(-1);
  const toggleIn = (row: ShimNode | undefined) =>
    row ? findAll(row, (n) => attr(n, 'aria-expanded') !== undefined)[0] : undefined;

  flushSync(() => {
    root.render(tree([...firstAttempt, retryCall, ...other], true));
  });
  const row = rowFor('Auth');
  const toggle = toggleIn(row);
  assert.ok(row && toggle);
  const propsKey = Object.keys(toggle).find((key) => key.startsWith('__reactProps$')) ?? '';
  flushSync(() => {
    (toggle[propsKey] as { onClick: () => void }).onClick();
  });
  assert.equal(attr(toggle, 'aria-expanded'), 'true');

  flushSync(() => {
    root.render(tree([...firstAttempt, retryCall, ...other, retryResult], true));
  });
  assert.equal(container.textContent.match(/Couldn't start/g)?.length, 2);
  assert.equal(rowFor('Auth'), row);
  assert.equal(attr(toggle, 'aria-expanded'), 'true');
  flushSync(() => {
    root.unmount();
  });
});

test('only text that looks like JSON waits on the detail chunk', async () => {
  assert.match(html([orphanResult('[INFO] ready on :5173')]), /\[INFO\] ready on :5173/);
  const { prelude } = await prerender(tree([orphanResult('\n  {"matches":[],"nextCursor":null}')]));
  const out = await new Response(prelude).text();
  assert.match(out, />Matches</);
  assert.match(out, />Next cursor</);
  assert.equal(out.match(/>None</g)?.length, 2);
  assert.doesNotMatch(out, /[{}[\]]|&quot;/);
});

async function failedOrphan(text: string): Promise<string> {
  const { prelude } = await prerender(tree([orphanResult(text, true)]));
  return new Response(prelude).text();
}

// The row's text once its disclosure is opened.
function openedFailure(output: string): string {
  const container = createProbeContainer() as unknown as ShimNode;
  const root = createRoot(container as never);
  flushSync(() => {
    root.render(createElement(ResultFields, { output, isError: true }));
  });
  const [toggle] = findAll(container, (n) => attr(n, 'aria-expanded') === 'false');
  const propsKey = Object.keys(toggle).find((key) => key.startsWith('__reactProps$')) ?? '';
  flushSync(() => {
    (toggle[propsKey] as { onClick: () => void }).onClick();
  });
  const text = container.textContent;
  flushSync(() => {
    root.unmount();
  });
  return text;
}

test('a failure that came as JSON, with its call out of view, is named by its words', async () => {
  const out = await failedOrphan('{"error":"No access","retryable":false}');
  assert.match(out, /Couldn&#x27;t run a tool<\/span><span[^>]*>No access</);
  assert.doesNotMatch(out, />Error</);
  assert.doesNotMatch(out, /[{}]|&quot;/);
  const opened = openedFailure('{"error":"No access","retryable":false}');
  assert.match(opened, /^Couldn't run a toolNo access/);
  assert.match(opened, /RetryableNo/);
  assert.doesNotMatch(opened, /[{}"]/);
});

test('a JSON failure with no words of its own still reads as an error, with its fields', async () => {
  const out = await failedOrphan('{"code":403,"retryable":false}');
  assert.match(out, /Couldn&#x27;t run a tool</);
  assert.doesNotMatch(out, /[{}]|&quot;/);
  assert.match(openedFailure('{"code":403,"retryable":false}'), /Code403RetryableNo/);
  assert.match(
    openedFailure('{"error":{"code":403,"message":"Token expired"}}'),
    /^Couldn't run a toolToken expired/,
  );
});

test('a failure sent as a JSON string reads without its quotes', async () => {
  const out = await failedOrphan('"Permission denied"');
  assert.match(out, />Permission denied</);
  assert.doesNotMatch(out, /&quot;/);
});

test('an error field that is itself encoded JSON reads by its words, never its syntax', async () => {
  const nested = JSON.stringify({ error: JSON.stringify({ message: 'No access' }) });
  const out = await failedOrphan(nested);
  assert.match(out, />No access</);
  assert.doesNotMatch(out, /[{}]|&quot;|message/);
  const opened = openedFailure(nested);
  assert.match(opened, /^Couldn't run a toolNo access/);
  assert.match(opened, /MessageNo access/);
  assert.doesNotMatch(opened, /[{}"]/);

  const wordless = JSON.stringify({ error: JSON.stringify({ code: 403 }) });
  const fallback = await failedOrphan(wordless);
  assert.match(fallback, /Couldn&#x27;t run a tool</);
  assert.doesNotMatch(fallback, /[{}]|&quot;|code/);
  assert.match(openedFailure(wordless), /Code403/);

  const quoted = await failedOrphan(JSON.stringify({ error: '"Permission denied"' }));
  assert.match(quoted, />Permission denied</);
  assert.doesNotMatch(quoted, /&quot;/);

  const blank = await failedOrphan(JSON.stringify({ error: '""', message: 'Permission denied' }));
  assert.match(blank, />Permission denied</);
});

test('a plain or broken failure with its call out of view shows at once', () => {
  assert.match(html([orphanResult('Permission denied', true)]), />Permission denied</);
  assert.match(html([orphanResult('{broken', true)]), />\{broken</);
});
