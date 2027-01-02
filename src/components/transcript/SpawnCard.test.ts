import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TranscriptEvent } from '@droidex/protocol';
import { StaticStoreProvider, type AppState } from '../../hooks/useStore';
import { spawnedChat } from '../../lib/tools';
import ChatSpawns from './ChatSpawns';

function event(id: string, extra: Partial<TranscriptEvent>): TranscriptEvent {
  return {
    id,
    appSessionId: 'lead',
    sourceSessionId: 'lead',
    role: 'primary',
    ts: 0,
    ...extra,
  } as TranscriptEvent;
}

function spawn(id: string, title: string) {
  return {
    call: event(`${id}-call`, {
      kind: 'tool_call',
      toolUseId: id,
      toolName: 'mcp__droidex-sessions__session_start',
      toolArgs: { title, prompt: `Do ${title}.`, report_back: true },
    }),
    result: event(`${id}-result`, {
      kind: 'tool_result',
      toolUseId: id,
      text: JSON.stringify({ ok: true, sessionId: id, title, report_back: true }),
    }),
  };
}

test('started chats read as one card that follows each chat live', () => {
  const session = (id: string, streaming: boolean) => ({
    appSessionId: id,
    title: `Chat ${id}`,
    phase: streaming ? 'running' : 'completed',
    streaming,
    updatedAt: 1,
  });
  const state = {
    sessions: { a: session('a', true), b: session('b', false) },
    transcripts: {
      a: [event('t', { kind: 'text', author: 'agent', text: 'Checking the reload path.' })],
    },
    pendingPermissions: { b: [{ id: 'p' }] },
    pendingQuestions: {},
    pendingSecrets: {},
    activeAppSessionId: 'lead',
    sessionLastSeen: {},
    prWatches: {},
    chatMetadata: {},
  } as unknown as AppState;
  const html = renderToStaticMarkup(
    createElement(
      StaticStoreProvider,
      { state, dispatch: () => undefined },
      createElement(ChatSpawns, {
        spawns: [spawn('a', 'Find it'), spawn('b', 'Fix it')],
        sessionLive: false,
      }),
    ),
  );
  assert.match(html, /Started 2 agents/);
  assert.match(html, /Chat a/);
  assert.match(html, /shimmer-text[^"]*">Checking the reload path\.</);
  assert.match(html, />Needs approval</);
  assert.equal(spawnedChat('Refused: no such folder.'), null);
  const waiting = spawn('w', 'Wait for it');
  waiting.result.text = JSON.stringify({
    ok: true,
    sessionId: 'w',
    report_back: true,
    delivery: 'waiting',
  });
  const queued = renderToStaticMarkup(
    createElement(
      StaticStoreProvider,
      { state, dispatch: () => undefined },
      createElement(ChatSpawns, { spawns: [waiting], sessionLive: false }),
    ),
  );
  assert.match(queued, /Starting 1 agent/);
  assert.match(queued, />Waiting to start</);
  assert.match(queued, /disabled/);
  const mixed = renderToStaticMarkup(
    createElement(
      StaticStoreProvider,
      { state, dispatch: () => undefined },
      createElement(ChatSpawns, { spawns: [spawn('a', 'Find it'), waiting], sessionLive: false }),
    ),
  );
  assert.match(mixed, />Started 1 agent · 1 waiting</);
  const unanswered = renderToStaticMarkup(
    createElement(
      StaticStoreProvider,
      { state, dispatch: () => undefined },
      createElement(ChatSpawns, { spawns: [{ call: waiting.call }], sessionLive: false }),
    ),
  );
  assert.match(unanswered, />1 agent didn&#x27;t start</);
});
