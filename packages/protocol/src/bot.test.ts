import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionSummary } from './sessions.js';
import { botCommandSchema, isServerEvent } from './wire.js';

function summary(patch: Partial<SessionSummary>): SessionSummary {
  return {
    appSessionId: 'chat-1',
    provider: 'codex',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: 'Fix the auth test',
    goal: '',
    cwd: '/repo',
    autonomy: 'medium',
    phase: 'running',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 1,
    updatedAt: 2,
    ...patch,
  };
}

const child = summary({
  startedBy: { by: 'bot', botId: 'bot-1', commitmentId: 'c_1' },
  botTools: 'writer-3f9a1c2e',
});
const home = summary({ appSessionId: 'home-1', sessionPurpose: 'bot', botTools: 'home-0b1c2d3e' });

test('Home text keeps its indentation', () => {
  const text = '  keep\n    this indented\n';
  assert.deepEqual(botCommandSchema.parse({ type: 'bot.home.send', requestId: 'r1', text }), {
    type: 'bot.home.send',
    requestId: 'r1',
    text,
  });
});

test('Bot ownership must be whole and match the session that holds it', () => {
  const mismatched = [
    summary({ botTools: 'reader-3f9a1c2e' }),
    { ...home, botTools: undefined },
    { ...child, botTools: undefined },
    { ...home, startedBy: { by: 'chat', appSessionId: 'chat-1', reportBack: true } },
    { ...child, sessionPurpose: 'bot' },
    { ...child, sessionPurpose: 'assistant' },
    { ...child, botTools: 'home-3f9a1c2e' },
    { ...home, sessionPurpose: 'chat' },
    { ...child, botTools: 'writer-xyz' },
    { ...child, startedBy: { by: 'bot', botId: 'bot-1', commitmentId: 'Fix the auth test' } },
  ];
  for (const session of mismatched)
    assert.equal(
      isServerEvent({ type: 'session.updated', session }),
      false,
      JSON.stringify(session),
    );
});
