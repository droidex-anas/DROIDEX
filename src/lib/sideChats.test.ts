import assert from 'node:assert/strict';
import test from 'node:test';
import { promptWithSideChatReplies } from './sideChats';

test('side-chat answers ride after the prompt in a block the sidecar strips on replay', () => {
  assert.equal(promptWithSideChatReplies('Use this', []), 'Use this');
  assert.equal(
    promptWithSideChatReplies('Use this', ['Sort by date first.']),
    [
      'Use this',
      '',
      '<side_chat_replies>',
      'The user attached these answers from a side chat about this conversation.',
      '<reply>',
      'Sort by date first.',
      '</reply>',
      '</side_chat_replies>',
    ].join('\n'),
  );
});
