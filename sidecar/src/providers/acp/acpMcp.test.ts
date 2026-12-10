import assert from 'node:assert/strict';
import test from 'node:test';
import { startAcpMcp } from './acpMcp.js';

test('owned MCP configs get random aliases while user servers keep their names', async () => {
  const started = await startAcpMcp(
    [
      { name: 'droidex-canvas_canvas', command: '/bin/echo', args: [], env: {} },
      { name: 'droidex-browser', command: '/bin/echo', args: [], env: {} },
    ],
    [],
    undefined,
    ['droidex-browser'],
    'OpenCode',
  );
  assert.equal(started.servers[0]?.name, 'droidex-canvas_canvas');
  const owned = started.servers[1];
  assert.match(owned?.name ?? '', /^droidex-browser-[0-9a-f]{12}$/);
  assert.equal(started.ownedServerAliases.get(owned?.name ?? ''), 'droidex-browser');
  assert.equal(started.ownedServerAliases.has('droidex-canvas_canvas'), false);
  assert.equal(started.ownedServerAliases.has('droidex-browser'), false);
});
