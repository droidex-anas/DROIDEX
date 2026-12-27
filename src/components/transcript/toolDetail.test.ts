import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TranscriptEvent } from '@droidex/protocol';
import ToolDetail, { ResultFields } from './toolDetail';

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

test('a stopped secret command keeps breaks in its output and reports the output cap', () => {
  const html = render(
    call('droidex-sessions___secret_run', { argv: ['show-output'] }),
    JSON.stringify({
      status: 'ran',
      stdout: 'abc\x1b[31mdef',
      exitCode: null,
      signal: 'SIGTERM',
      truncated: true,
    }),
  );
  assert.match(html, /Stopped by SIGTERM.*abc def.*Output cut at 64 KB/s);
});

test('tool prose never loads remote images or renders app and svg fences', () => {
  const html = render(
    call('droidex-project___read_handoff', { task: 'T1' }),
    JSON.stringify({
      task: 'T1',
      path: 'tasks/T1/HANDOFF.md',
      content:
        '![pixel](https://tracker.example/p.png)\n\n```svg\n<svg onload="alert(1)"></svg>\n```\n\n```app\n{"title":"x"}\n```',
    }),
  );
  assert.doesNotMatch(html, /<img|tracker\.example\/p\.png"|<svg onload/);
  assert.match(html, /&lt;svg/);
});

test('a long list or a wide result keeps its other items one click away', () => {
  const chats = Array.from({ length: 30 }, (_, index) => ({
    id: `s${String(index)}`,
    title: `Chat ${String(index)}`,
  }));
  const html = render(call('mcp__other__list_things', {}), JSON.stringify({ chats }));
  assert.match(html, /<button[^>]*>(<[^>]+>)*Show 22 more</);
  // A huge list reveals a bounded batch at a time.
  const many = Array.from({ length: 100 }, (_, index) => ({ id: `s${String(index)}`, title: 'x' }));
  assert.match(
    render(call('mcp__other__list_things', {}), JSON.stringify({ chats: many })),
    /Show 25 more · 92 left/,
  );
  const wide = Object.fromEntries(many.map((_, index) => [`field_${String(index)}`, index]));
  const fields = renderToStaticMarkup(
    createElement(ResultFields, { output: JSON.stringify(wide) }),
  );
  assert.equal(fields.match(/<dt/g)?.length, 8);
  assert.match(fields, /Show 25 more · 92 left/);
  assert.match(fields, /aria-label="Tool details"/);
});

test('a message to a worker says whether it arrived now or waits for its next turn', () => {
  const event = call('droidex-project___message_agent', {
    task: 'T1',
    sender: 'lead',
    text: 'Rebase first',
  });
  assert.match(render(event, '{"task":"T1","delivered":"next-turn"}'), /Queued for its next turn/);
  assert.match(render(event, '{"task":"T1","delivered":"now"}'), /Delivered now/);
  const unknown = render(event, '{"task":"T1","delivered":"unknown"}');
  assert.match(unknown, /delivery was not confirmed/);
  assert.doesNotMatch(unknown, /Delivered now/);
});

test('a PR watch says what it does, and only its own answer can say nothing is watched', () => {
  const event = call('mcp__droidex-sessions__pr_watch_set', { mode: 'fix', pr: 9 });
  const nothing = /watches no pull requests/;
  assert.match(render(event), /Checking[^]*Auto-fix is on[^]*PR #9/);
  assert.doesNotMatch(render(event, 'Request was cancelled'), nothing);
  assert.match(render(event, 'Request was cancelled'), /Request was cancelled/);
  assert.match(render(event, '{"watches":[]}'), nothing);
  const watches = [
    { prUrl: 'https://github.com/o/r/pull/9', prNumber: 9, mode: 'fix', status: 'settling' },
    { prUrl: 'https://github.com/o/r/pull/8', prNumber: 8, mode: 'notify' },
  ];
  const html = render(event, JSON.stringify({ watches }));
  assert.match(html, /Waiting for checks and reviewers to finish[^]*PR #9[^]*Watching[^]*PR #8/);
});
