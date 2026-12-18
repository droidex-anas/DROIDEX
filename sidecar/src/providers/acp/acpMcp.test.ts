import assert from 'node:assert/strict';
import test from 'node:test';
import { startAcpMcp } from '../acp/acpMcp.js';

test('owned MCP configs get random aliases while user servers keep their names', async () => {
  const started = await startAcpMcp({
    label: 'OpenCode',
    configs: [
      { name: 'droidex-canvas_canvas', command: '/bin/echo', args: [], env: {} },
      { name: 'droidex-browser', command: '/bin/echo', args: [], env: {} },
    ],
    servers: [],
    checkCapabilities: true,
    ownedServerNames: ['droidex-browser'],
    aliasOwned: true,
  });
  assert.equal(started.servers[0]?.name, 'droidex-canvas_canvas');
  const owned = started.servers[1];
  assert.match(owned?.name ?? '', /^droidex-browser-[0-9a-f]{12}$/);
  assert.equal(started.ownedServerAliases.get(owned?.name ?? ''), 'droidex-browser');
  assert.equal(started.ownedServerAliases.has('droidex-canvas_canvas'), false);
  assert.equal(started.ownedServerAliases.has('droidex-browser'), false);
});

test('unsupported owned remote servers are omitted while user servers still fail', async () => {
  const canvas = {
    name: 'droidex-canvas',
    type: 'http' as const,
    url: 'http://127.0.0.1:3000/mcp',
    headers: [],
  };

  const started = await startAcpMcp({
    label: 'ACP',
    configs: [canvas],
    servers: [],
    checkCapabilities: true,
    capabilities: { http: false, sse: false },
    ownedServerNames: ['droidex-canvas'],
    aliasOwned: true,
    dropUnsupportedOwned: true,
  });
  assert.deepEqual(started.servers, []);
  assert.equal(started.ownedServerAliases.size, 0);

  await assert.rejects(
    startAcpMcp({
      label: 'ACP',
      configs: [canvas],
      servers: [],
      checkCapabilities: true,
      capabilities: { http: false, sse: false },
    }),
    /ACP does not support HTTP MCP server: droidex-canvas/,
  );
});
