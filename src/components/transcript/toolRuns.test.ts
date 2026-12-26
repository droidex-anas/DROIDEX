import { ProjectTranscript } from './projectTranscript';
import { projectTranscriptFor } from '../../features/projects/projectTranscript';
import { createProbeContainer } from '../../lib/domShim';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectView, TranscriptEvent } from '@droidex/protocol';
import { renderToolEvents } from './rows';

// The Project the transcript names its tasks from.
const projectTranscript = projectTranscriptFor({
  id: 'p',
  lead: { provider: 'droid' },
  tasks: [
    { id: 'T1', title: 'Schema' },
    { id: 'T2', title: 'Auth' },
    { id: 'T3', title: 'Docs' },
    { id: 'T4', title: 'Deploy' },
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
