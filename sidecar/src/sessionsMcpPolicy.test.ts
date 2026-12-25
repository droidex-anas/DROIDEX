import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SESSIONS_MCP_SERVER_NAME,
  sessionsGrantScope,
  sessionsToolDisplay,
  shouldAutoApproveSessionsTool,
} from './sessionsMcpPolicy.js';

const LEVELS = ['off', 'low', 'medium', 'high'] as const;
const FREE = ['check_limits', 'session_list', 'session_read'];
const ASKS_BELOW_HIGH = ['session_start', 'session_send', 'session_stop'];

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
  for (const name of [
    'session_start',
    'droidex_sessions___session_start',
    'mcp__droidex-sessions__session_start',
  ]) {
    assert.deepEqual(sessionsToolDisplay(SESSIONS_MCP_SERVER_NAME, name, input), {
      title: 'Start chat "Writer"',
      detail: 'Write the report.',
    });
  }
  assert.equal(sessionsToolDisplay('external', 'session_start', input), null);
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
