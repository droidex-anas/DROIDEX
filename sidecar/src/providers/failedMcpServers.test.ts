import assert from 'node:assert/strict';
import test from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { startAcpMcp } from './acp/acpMcp.js';
import { ClaudeEventMapper } from './claude/claudeEvents.js';

test('Claude servers that did not start are reported once, and again when that changes', () => {
  const mapper = new ClaudeEventMapper('app-1');
  const turnOpens = (status: string) =>
    mapper.map({
      type: 'system',
      subtype: 'init',
      mcp_servers: [
        { name: 'figma', status },
        { name: 'droidex-browser', status: 'connected' },
      ],
    } as SDKMessage);
  assert.deepEqual(turnOpens('failed'), [{ failedMcpServers: ['figma'] }]);
  assert.deepEqual(turnOpens('failed'), []);
  assert.deepEqual(turnOpens('connected'), [{ failedMcpServers: [] }]);
});

test('an ACP chat opens without a server its harness cannot take, but not without its own role', async () => {
  const start = (name: string) =>
    startAcpMcp({
      servers: [],
      configs: [{ type: 'http', name, url: 'http://127.0.0.1:1', headers: [] }],
      ownedServerNames: [name],
      capabilities: {},
      checkCapabilities: true,
      label: 'Agent',
    });
  const opened = await start('droidex-browser');
  assert.deepEqual([opened.servers, opened.missing], [[], ['droidex-browser']]);
  await assert.rejects(start('droidex-project'), /does not support HTTP MCP server/);
});
