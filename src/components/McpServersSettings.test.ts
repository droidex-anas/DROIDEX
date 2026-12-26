import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { McpServerInfo } from '@droidex/protocol';
import { everywhere, startTokens, tokenCount } from '../features/mcp-servers/mcpServers.js';
import { McpServerRow } from '../features/mcp-servers/McpServerRow.js';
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
      chatsPendingRestart: 0,
      isLoading: false,
      isMutating: false,
      isRestarting: false,
      connectors: {
        isWaiting: () => false,
        connect: () => Promise.resolve(true),
        signIn: () => Promise.resolve(true),
        disconnect: () => Promise.resolve(true),
        cancel: () => undefined,
      },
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

test('a sign-in that failed says why on the closed row', () => {
  const html = renderToStaticMarkup(
    createElement(McpServerRow, {
      server: { ...github, name: 'droidex-notion', owner: 'connector', requiresAuth: true },
      servers: [],
      actions: {
        onSwitch: () => undefined,
        onRemove: () => undefined,
        onAuthenticate: () => undefined,
      },
      problem: 'Access was not allowed.',
    }),
  );
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /role="alert"[^>]*>Access was not allowed\./);
});

test('open chats with their old servers can be restarted', () => {
  assert.doesNotMatch(render({ isRestarting: true }), /restart/i);
  assert.match(render({ chatsBehind: 1, chatsPendingRestart: 1 }), /restart when you send/);
  assert.match(render({ chatsBehind: 2 }), /2 open chats still have their old servers/);
});

test('a total leaves out what is off and marks what it cannot count', () => {
  assert.deepEqual(startTokens(servers, 'claude'), {
    now: 904,
    before: 1308,
    isComplete: true,
    isBaselineComplete: true,
  });
  const unsized: McpServerInfo = { ...github, loads: [{ harness: 'claude', enabled: true }] };
  const { now, isComplete } = startTokens([unsized, canvas], 'claude');
  assert.equal(tokenCount(now, { isComplete }), '≈ 0+');
});

test('everywhere includes only verified connections even when labels collide', () => {
  const one = { ...github, connectionId: 0 };
  const alias = { ...one, name: 'work', loads: [{ harness: 'codex' as const, enabled: true }] };
  const other = { ...one, connectionId: 1 };
  assert.deepEqual(
    everywhere([one, other, github, alias], one).map((place) => place.server.name),
    ['github', 'work'],
  );
  assert.deepEqual(
    everywhere([one, other, github, alias], github).map((place) => place.server),
    [github],
  );
});

test('the baseline excludes native disables and stays partial for an unknown switched-off cost', () => {
  const disabled = { ...github, status: 'disabled' as const };
  const off = { ...github, loads: [{ harness: 'claude' as const, enabled: false }] };
  assert.deepEqual(startTokens([disabled, off, canvas], 'claude'), {
    now: 0,
    before: 404,
    isComplete: true,
    isBaselineComplete: false,
  });
  assert.match(render({ servers: [disabled, off, canvas] }), /was ≈ 404\+/);
});
