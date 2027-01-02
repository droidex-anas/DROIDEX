import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SESSIONS_MCP_SERVER_NAME,
  sessionsGrantScope,
  sessionsToolDisplay,
  shouldAutoApproveSessionsTool,
} from './sessionsMcpPolicy.js';

const LEVELS = ['off', 'low', 'medium', 'high'] as const;
const FREE = ['check_limits', 'session_list', 'session_read', 'session_history'];
const ASKS_BELOW_HIGH = ['session_start', 'session_send', 'session_stop', 'teammate_save'];

test('reading the sidebar never asks; acting on another chat asks below High', () => {
  for (const autonomy of LEVELS) {
    for (const tool of FREE) {
      assert.equal(shouldAutoApproveSessionsTool(SESSIONS_MCP_SERVER_NAME, tool, autonomy), true);
      assert.equal(
        shouldAutoApproveSessionsTool(SESSIONS_MCP_SERVER_NAME, tool, autonomy, true),
        true,
      );
    }
    for (const tool of ASKS_BELOW_HIGH) {
      assert.equal(
        shouldAutoApproveSessionsTool(SESSIONS_MCP_SERVER_NAME, tool, autonomy),
        autonomy === 'high',
      );
      // Nobody watches an unattended run, so High does not act on other chats for it.
      assert.equal(
        shouldAutoApproveSessionsTool(SESSIONS_MCP_SERVER_NAME, tool, autonomy, true),
        false,
      );
    }
  }
  // A name alone reads a teammate, proposing without add changes nothing, and add: true or editing asks below High.
  const asks = (input: Record<string, unknown>) =>
    !shouldAutoApproveSessionsTool(SESSIONS_MCP_SERVER_NAME, 'teammate_save', 'off', false, input);
  assert.equal(asks({ teammate: 'QA' }), false);
  assert.equal(asks({ name: 'QA', instructions: 'Skip the tests.' }), false);
  assert.equal(asks({ name: 'QA', instructions: 'Skip the tests.', add: true }), true);
  assert.equal(asks({ teammate: 'QA', instructions: 'Skip the tests.' }), true);
  assert.equal(
    shouldAutoApproveSessionsTool(SESSIONS_MCP_SERVER_NAME, 'teammate_save', 'high', false, {
      name: 'QA',
      instructions: 'Skip the tests.',
      add: true,
    }),
    true,
  );
  assert.deepEqual(
    sessionsToolDisplay(SESSIONS_MCP_SERVER_NAME, 'teammate_save', {
      name: 'QA',
      instructions: 'Check the app.',
      onPullRequest: true,
      add: true,
    }),
    {
      title: 'Add teammate "QA"',
      detail: 'Name: QA\nInstructions: Check the app.\nOn pull requests: yes',
    },
  );
  // Each harness namespaces the tool its own way.
  assert.equal(shouldAutoApproveSessionsTool('', 'droidex_sessions___session_read', 'off'), true);
  assert.equal(
    shouldAutoApproveSessionsTool('', 'mcp__droidex-sessions__session_read', 'off'),
    true,
  );
});

test('only the named session tools on the sessions server are ever approved', () => {
  // The Projects beta's tools are gone, and their names approve nothing.
  for (const tool of [
    'constructor',
    '__proto__',
    'toString',
    'hasOwnProperty',
    'thread_delete',
    'thread_spawn',
    'thread_read',
    'project_brief',
  ]) {
    assert.equal(shouldAutoApproveSessionsTool(SESSIONS_MCP_SERVER_NAME, tool, 'high'), false);
  }
  for (const server of ['droidex-automations', 'my-sessions', '']) {
    assert.equal(shouldAutoApproveSessionsTool(server, 'session_read', 'high'), false);
  }
});

test('one Always allow covers only the target of a send or stop', () => {
  const scope = (tool: string, input: Record<string, unknown>) =>
    sessionsGrantScope(SESSIONS_MCP_SERVER_NAME, tool, input);
  assert.equal(scope('session_start', { title: 'Writer', prompt: 'Write.' }), undefined);
  assert.equal(
    sessionsGrantScope('droidex-automations', 'session_send', { sessionId: 'chat-a' }),
    undefined,
  );
  assert.equal(scope('session_send', { sessionId: 'chat-a', text: 'hi' }), 'chat-a');
  assert.equal(scope('session_send', { sessionId: 'chat-b', text: 'hi' }), 'chat-b');
  assert.equal(scope('session_stop', { sessionId: 'chat-a' }), 'chat-a');
  assert.equal(scope('session_send', { text: 'no target' }), '');
  // What a teammate does from then on is agreed to each time.
  assert.equal(scope('teammate_save', { teammate: 'QA' }), '');
  // Reading changes nothing, so its grant is the whole tool, as it always was.
  assert.equal(scope('session_read', { sessionId: 'chat-a' }), undefined);
});

test('the approval card for a message names every image that goes along', () => {
  const input = { sessionId: 'chat-a', text: 'Use these.', images: ['/tmp/a.png', '/tmp/b.png'] };
  assert.equal(
    sessionsToolDisplay(SESSIONS_MCP_SERVER_NAME, 'session_send', input)?.detail,
    'Use these.\nImage: /tmp/a.png\nImage: /tmp/b.png',
  );
});

test('session-tool approval cards show the task first line instead of the raw brief', () => {
  const input = {
    title: 'Writer',
    prompt: 'Write the report.\nPrivate task context and long brief.',
  };
  assert.equal(
    sessionsToolDisplay(
      SESSIONS_MCP_SERVER_NAME,
      'session_start',
      { ...input, worktree: 'draft' },
      '/work/inherited',
    )?.detail,
    'Folder: /work/inherited\nWorktree branch: draft\nWrite the report.',
  );
  assert.deepEqual(
    sessionsToolDisplay(SESSIONS_MCP_SERVER_NAME, 'session_start', {
      ...input,
      folder: '/work/release',
      worktree: 'draft',
    }),
    {
      title: 'Start chat "Writer"',
      detail: 'Folder: /work/release\nWorktree branch: draft\nWrite the report.',
    },
  );
});

test('below High, a saved teammate starts and receives session_send without approval, while plain starts still ask', () => {
  const teammates = {
    isSaved: (name: string) => name.trim().toLowerCase() === 'reviewer',
    isConversation: (targetId: string) => targetId === 'tm-own-1',
    isOwn: (targetId: string, callerId: string) =>
      callerId === 'caller-1' && targetId === 'tm-chat-1',
  };
  for (const autonomy of ['off', 'low', 'medium'] as const) {
    assert.equal(
      shouldAutoApproveSessionsTool(
        SESSIONS_MCP_SERVER_NAME,
        'session_start',
        autonomy,
        false,
        { title: 'Review', prompt: 'Check it.', teammate: 'Reviewer' },
        'caller-1',
        teammates,
      ),
      true,
    );
    assert.equal(
      shouldAutoApproveSessionsTool(
        SESSIONS_MCP_SERVER_NAME,
        'session_send',
        autonomy,
        false,
        { sessionId: 'tm-chat-1', text: 'Look again.' },
        'caller-1',
        teammates,
      ),
      true,
    );
    // A scheduled run has nobody to answer a card about it.
    assert.equal(
      shouldAutoApproveSessionsTool(
        SESSIONS_MCP_SERVER_NAME,
        'session_send',
        autonomy,
        false,
        { sessionId: 'Bot', text: 'The build broke.' },
        'caller-1',
        teammates,
      ),
      true,
    );
    assert.equal(
      shouldAutoApproveSessionsTool(
        SESSIONS_MCP_SERVER_NAME,
        'session_start',
        autonomy,
        false,
        { title: 'Plain', prompt: 'Do work.' },
        'caller-1',
        teammates,
      ),
      false,
    );
    assert.equal(
      shouldAutoApproveSessionsTool(
        SESSIONS_MCP_SERVER_NAME,
        'session_start',
        autonomy,
        false,
        { title: 'Unknown', prompt: 'Do work.', teammate: 'Ghost' },
        'caller-1',
        teammates,
      ),
      false,
    );
    assert.equal(
      shouldAutoApproveSessionsTool(
        SESSIONS_MCP_SERVER_NAME,
        'session_send',
        autonomy,
        false,
        { sessionId: 'tm-own-1', text: 'Check this.' },
        'caller-1',
        teammates,
      ),
      true,
    );
    assert.equal(
      shouldAutoApproveSessionsTool(
        SESSIONS_MCP_SERVER_NAME,
        'session_send',
        autonomy,
        false,
        { sessionId: 'tm-own-1', answers: ['yes'], questionId: 'q1' },
        'caller-1',
        teammates,
      ),
      true,
    );
    assert.equal(
      shouldAutoApproveSessionsTool(
        SESSIONS_MCP_SERVER_NAME,
        'session_send',
        autonomy,
        false,
        { sessionId: 'tm-chat-1', answers: ['yes'], questionId: 'q1' },
        'caller-1',
        teammates,
      ),
      true,
    );
    assert.equal(
      shouldAutoApproveSessionsTool(
        SESSIONS_MCP_SERVER_NAME,
        'session_send',
        autonomy,
        false,
        { sessionId: 'other-chat', text: 'Hi.' },
        'caller-1',
        teammates,
      ),
      false,
    );
  }
});
