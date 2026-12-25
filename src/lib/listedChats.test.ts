import assert from 'node:assert/strict';
import test from 'node:test';

import { isListedChat } from './listedChats';
import { sessionSummary } from '../test/sessionSummary';

test('the sidebar lists no Bot chat, even a restored one carrying only one Bot mark', () => {
  const botStarter = { by: 'bot', botId: 'bot', commitmentId: 'c_1' } as const;
  assert.equal(isListedChat(sessionSummary('chat')), true);
  for (const bot of [
    sessionSummary('home', { sessionPurpose: 'bot', botTools: 'home-0123abcd' }),
    sessionSummary('child', { startedBy: botStarter, botTools: 'writer-0123abcd' }),
    sessionSummary('home-without-tools', { sessionPurpose: 'bot' }),
    sessionSummary('child-without-tools', { startedBy: botStarter }),
    sessionSummary('tools-only', { botTools: 'reader-0123abcd' }),
  ])
    assert.equal(isListedChat(bot), false, bot.appSessionId);
});
