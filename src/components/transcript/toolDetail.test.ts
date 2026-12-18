import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TranscriptEvent } from '@droidex/protocol';
import ToolDetail, { ResultFields } from './toolDetail';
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

test('starting a chat previews the prompt, how it runs and the receipt in words', () => {
  const html = render(
    call('mcp__droidex-sessions__session_start', {
      title: 'Preview the app',
      prompt: 'Use an isolated profile.',
      harness: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
    }),
    JSON.stringify({
      ok: true,
      sessionId: 's123',
      title: 'Preview the app',
      harness: 'codex',
      model: 'gpt-6.2-sol',
      folder: '/Users/me/projects/app',
      delivery: 'waiting',
    }),
  );
  assert.match(html, /Use an isolated profile/);
  assert.match(html, />Codex · gpt-6.2-sol · High effort</);
  assert.match(html, /title="\/Users\/me\/projects\/app"[^>]*>Waiting to start · app</);
  assert.doesNotMatch(html, /s123/);
});

test('a list of records reads as one line each, with ids and exact values in the hover', () => {
  const updated = new Date(Date.now() - 2 * 24 * 3_600_000).toISOString();
  const html = render(
    call('mcp__droidex-sessions__session_list', {}),
    JSON.stringify({
      ok: true,
      sessions: [
        {
          sessionId: '4594f7cf-343e-4151-b67a-fa8031e99ae0',
          title: 'Fix the login page',
          status: 'Working',
          harness: 'droid',
          folder: '/Users/me/projects/web',
          updated,
        },
      ],
    }),
  );
  assert.match(html, />Fix the login page</);
  assert.match(html, />Working · Droid · web · 2d ago</);
  assert.match(html, /title="Session id: 4594f7cf-343e-4151-b67a-fa8031e99ae0/);
  assert.doesNotMatch(html, />4594f7cf|>Ok<|>Session id</);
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

test('a failure whose details came as JSON inside a string shows them as fields', () => {
  const html = render(
    call('mcp__linear__get_issue', { id: 'ENG-1' }),
    JSON.stringify({ error: JSON.stringify({ message: 'Denied', code: 403 }) }),
    true,
  );
  assert.match(html, />Denied</);
  assert.match(html, />403</);
  assert.doesNotMatch(html, RAW_JSON);
});

test('a structured failure previews its fields and offers the rest on demand', () => {
  // No arguments, so every label is the failure's own.
  const event = call('mcp__linear__get_issue', {});
  const nested = render(
    event,
    JSON.stringify({
      message: 'Request failed',
      error: JSON.stringify({ message: 'No access', code: 403 }),
    }),
    true,
  );
  assert.match(nested, />Request failed</);
  assert.match(nested, />No access</);
  assert.match(nested, />403</);
  assert.match(nested, /<dt[^>]*>(<[^>]+>)*[Ee]rror</);
  assert.doesNotMatch(nested, RAW_JSON);

  const coded = render(event, JSON.stringify({ error: 'Request failed', code: 403 }), true);
  assert.match(coded, />Request failed</);
  assert.match(coded, />403</);
  assert.match(coded, /<dt[^>]*>(<[^>]+>)*[Cc]ode</);

  const plain = render(event, JSON.stringify({ ok: false, error: 'Permission denied' }), true);
  assert.match(plain, />Permission denied</);
  assert.doesNotMatch(plain, /<dt/);

  // Fields holding only blanks say nothing, so the words still read alone.
  const hollow = render(
    event,
    JSON.stringify({ error: 'Permission denied', detail: { note: ' ' }, items: [null, ' '] }),
    true,
  );
  assert.match(hollow, />Permission denied</);
  assert.doesNotMatch(hollow, /<dt/);

  const wide = render(
    event,
    JSON.stringify({
      error: 'Request failed',
      ...Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`f${String(index)}`, index])),
    }),
    true,
  );
  assert.match(wide, />Request failed</);
  assert.match(wide, /Show 25 more · 37 left/);
});

test('a successful result keeps text that only looks like JSON as it was written', () => {
  const html = renderToStaticMarkup(
    createElement(ResultFields, { output: JSON.stringify({ stdout: '[]', source: '"hello"' }) }),
  );
  assert.match(html, />\[\]</);
  assert.match(html, />&quot;hello&quot;</);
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

test('a running Auto-fix PR change shows what it asked for, not "off"', () => {
  const html = render(
    call('mcp__droidex-sessions__pr_watch_set', {
      enabled: true,
      pr: 'https://github.com/o/r/pull/9',
    }),
  );
  assert.match(html, /Turning on/);
  assert.doesNotMatch(html, /is off/);
});

test('a long list keeps its other items one click away', () => {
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

test('an interrupted or unrecognised Auto-fix PR answer never claims the watch is off', () => {
  const event = call('mcp__droidex-sessions__pr_watch_set', { enabled: true, pr: 9 });
  const interrupted = renderToStaticMarkup(
    createElement(ToolDetail, { event, output: '', error: false, interrupted: true }),
  );
  assert.match(interrupted, /Interrupted while turning on/);
  assert.doesNotMatch(interrupted, /is off/);
  const text = render(event, 'Request was cancelled');
  assert.match(text, /Request was cancelled/);
  assert.doesNotMatch(text, /is off/);
  // The tool's own answer with no watch is the one way to say it is off.
  assert.match(render(event, '{"watch":null,"wakesRemaining":0}'), /is off/);
});

test('a result with no call shows every field, empty ones as None, a batch at a time', () => {
  const empty = renderToStaticMarkup(
    createElement(ResultFields, { output: '{"matches":[],"nextCursor":null}' }),
  );
  assert.match(empty, />Matches</);
  assert.match(empty, />Next cursor</);
  assert.equal(empty.match(/>None</g)?.length, 2);
  assert.doesNotMatch(empty, RAW_JSON);

  const wide = Object.fromEntries(
    Array.from({ length: 100 }, (_, index) => [`field_${String(index)}`, index]),
  );
  const large = renderToStaticMarkup(createElement(ResultFields, { output: JSON.stringify(wide) }));
  assert.equal(large.match(/<dt/g)?.length, 8);
  assert.match(large, /Show 25 more · 92 left/);
  assert.match(large, /aria-label="Tool details"/);
});
