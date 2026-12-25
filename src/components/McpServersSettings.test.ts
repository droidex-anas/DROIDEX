import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { McpServerInfo } from '@droidex/protocol';
import { startTokens, tokenCount } from '../features/mcp-servers/mcpServers.js';
import { McpServersSection } from './McpServersSettings.js';

const base = { source: 'user', isManaged: false, status: 'connected' } as const;
const canvas: McpServerInfo = {
  ...base,
  name: 'droidex-canvas',
  owner: 'droidex',
  loads: [
    { harness: 'droid', enabled: true, startTokens: 190 },
    { harness: 'claude', enabled: false, startTokens: 404 },
  ],
};
const project: McpServerInfo = {
  ...base,
  name: 'droidex-project',
  owner: 'droidex',
  fixed: 'Only in Projects, which cannot run without it.',
  loads: [],
};
const github: McpServerInfo = {
  ...base,
  name: 'github',
  owner: 'claude',
  origin: '~/.claude.json',
  toolCount: 46,
  loads: [{ harness: 'claude', enabled: true, startTokens: 904 }],
};
const servers = [github, project, canvas];

function render(overrides: Partial<Parameters<typeof McpServersSection>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(McpServersSection, {
      servers,
      groups: [
        { owner: 'droidex', state: 'ready' },
        { owner: 'claude', state: 'ready' },
        { owner: 'codex', state: 'failed', message: 'Codex did not answer in time.' },
        { owner: 'opencode', state: 'missing' },
      ],
      chatsBehind: 0,
      isLoading: false,
      isMutating: false,
      isRestarting: false,
      onRefresh: () => undefined,
      onAdd: () => undefined,
      onRestart: () => undefined,
      actions: {
        onSwitch: () => undefined,
        onRemove: () => undefined,
        onAuthenticate: () => undefined,
      },
      ...overrides,
    }),
  );
}

test('the page lists DROIDEX first, then each harness, and says where a server is from', () => {
  const html = render();
  assert.ok(html.indexOf('Canvas') < html.indexOf('github'));
  assert.match(html, /~\/\.claude\.json · 46 tools/);
  assert.match(html, /Codex did not answer in time\./);
  assert.doesNotMatch(html, /OpenCode/);
});

test('a server no chat can go without has its reason and no switch', () => {
  const html = render({ servers: [project] });
  assert.match(html, /Only in Projects, which cannot run without it\./);
  assert.doesNotMatch(html, /role="switch"/);
});

test('open chats with their old servers can be restarted', () => {
  assert.doesNotMatch(render(), /Restart/);
  assert.match(render({ chatsBehind: 2 }), /2 open chats still have their old servers/);
});

test('a total leaves out what is off and marks what it cannot count', () => {
  assert.deepEqual(startTokens(servers, 'claude'), { now: 904, before: 1308, isComplete: true });
  const unsized: McpServerInfo = { ...github, loads: [{ harness: 'claude', enabled: true }] };
  const { now, isComplete } = startTokens([unsized, canvas], 'claude');
  assert.equal(tokenCount(now, { isComplete }), '≈ 0+');
});
