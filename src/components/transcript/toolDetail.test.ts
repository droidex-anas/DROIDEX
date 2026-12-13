import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TranscriptEvent } from '@droidex/protocol';
import ToolDetail from './toolDetail';
import { ToolActionsContext, type HandoffTarget } from './toolActions';

function call(toolName: string, toolArgs: unknown): TranscriptEvent {
  return {
    id: 'c1',
    appSessionId: 'lead',
    sourceSessionId: 'lead',
    role: 'primary',
    ts: 0,
    kind: 'tool_call',
    toolName,
    toolArgs,
  } as TranscriptEvent;
}

const render = (event: TranscriptEvent, output = '', error = false) =>
  renderToStaticMarkup(createElement(ToolDetail, { event, output, error }));

// Rendered JSON shows as escaped quotes around a key.
const RAW_JSON = /\{&quot;|&quot;:|\\n/;

test('a plan update lists its tasks in order with ids, titles and harnesses', () => {
  const html = render(
    call('droidex-project___update_plan', {
      reason: 'Split the UI work',
      tasks: [
        { id: 'T2', title: 'Wire the panel', harness: 'codex', order: 2 },
        { id: 'T1', title: 'Shape the data', harness: 'droid', order: 1 },
      ],
    }),
    '{"plan_version":3}',
  );
  assert.match(html, /Split the UI work/);
  assert.ok(html.indexOf('Shape the data') < html.indexOf('Wire the panel'));
  assert.match(html, />T1</);
  assert.match(html, />Codex</);
  assert.doesNotMatch(html, RAW_JSON);
});

test('a handoff reads as Markdown and offers Open only when the host can open it', () => {
  const event = call('mcp__droidex-project__read_handoff', { task: 'T1' });
  const output = JSON.stringify({
    task: 'T1',
    path: 'tasks/T1/HANDOFF.md',
    stale: true,
    stale_reason: 'The plan moved on',
    content: '# Done\n\n- Shipped the parser',
  });
  const bare = render(event, output);
  assert.match(bare, /<h1[^>]*>Done<\/h1>/);
  assert.match(bare, /May be out of date/);
  assert.doesNotMatch(bare, />Open</);
  assert.doesNotMatch(bare, RAW_JSON);

  const opened: HandoffTarget[] = [];
  const wired = renderToStaticMarkup(
    createElement(
      ToolActionsContext.Provider,
      { value: { openHandoff: (target: HandoffTarget) => opened.push(target) } },
      createElement(ToolDetail, { event, output, error: false }),
    ),
  );
  assert.match(wired, />Open</);
});

test('any other tool shows its arguments and answer as labelled fields, never JSON', () => {
  const html = render(
    call('mcp__linear__search_issues', { query: 'crash on start', team_id: 'ENG' }),
    JSON.stringify({ issues: [{ id: 'ENG-1', title: 'Crash on start' }], total: 1 }),
  );
  assert.match(html, /Query/);
  assert.match(html, /crash on start/);
  assert.match(html, /Crash on start/);
  assert.doesNotMatch(html, RAW_JSON);
});

test('a refusal shows its words, not the error object', () => {
  const html = render(
    call('droidex-project___start_agent', { task: 'T1' }),
    '{"ok":false,"error":"T1 is already running"}',
    true,
  );
  assert.match(html, /T1 is already running/);
  assert.doesNotMatch(html, RAW_JSON);
});
