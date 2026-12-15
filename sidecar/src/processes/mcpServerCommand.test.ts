import assert from 'node:assert/strict';
import test from 'node:test';
import { startsMcpServer } from './mcpServerCommand.js';

test('an MCP server is named by its program, not by a shell running one', () => {
  assert.equal(startsMcpServer('npm exec @playwright/mcp@latest'), true);
  assert.equal(startsMcpServer('uvx mcp-server-git'), true);
  assert.equal(startsMcpServer('/bin/zsh -lc node mcp/server.js'), false);
  assert.equal(startsMcpServer('npx -y some-mcpx'), false);
});
