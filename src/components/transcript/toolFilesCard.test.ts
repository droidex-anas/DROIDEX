import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TranscriptEvent } from '@droidex/protocol';
import { renderToolEvents } from './rows';

// Correlated call/result pairs so the group renderer can fold each result
// into its call instead of leaking it as raw activity.
function callEvent(id: string, toolName: string, toolArgs: unknown): TranscriptEvent {
  return {
    id,
    appSessionId: 's',
    sourceSessionId: 's',
    role: 'primary',
    ts: 0,
    kind: 'tool_call',
    toolUseId: id,
    toolName,
    toolArgs,
  };
}

function resultEvent(id: string, text: string, isError = false): TranscriptEvent {
  return {
    id: `${id}-result`,
    appSessionId: 's',
    sourceSessionId: 's',
    role: 'primary',
    ts: 0,
    kind: 'tool_result',
    toolUseId: id,
    text,
    ...(isError ? { isError } : {}),
  };
}

// File rows are dispatched by renderToolEvents, so these render through it.
function renderGroup(events: TranscriptEvent[]): string {
  return renderToStaticMarkup(createElement('div', null, ...renderToolEvents(events)));
}

test('a failed call in a burst surfaces its error inline and keeps the other chips', () => {
  const html = renderGroup([
    callEvent('r1', 'Read', { file_path: 'src/main.tsx' }),
    callEvent('r2', 'Read', { file_path: 'src/lib/store.ts' }),
    resultEvent('r1', '// main'),
    resultEvent('r2', 'EACCES: permission denied', true),
  ]);
  assert.match(html, /EACCES: permission denied/);
  assert.doesNotMatch(html, /bg-danger-soft|>Error</);
  for (const name of ['main.tsx', 'store.ts']) assert.match(html, new RegExp(`>${name}<`));
});
