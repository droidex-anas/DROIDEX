import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ProviderKind, SessionPurpose } from '@droidex/protocol';

import { openChats, withoutSwitchedOff } from './chatMcpServers.js';
import { mcpSwitches } from './mcpSwitches.js';
import { outsideServersOff } from './providers/codex/appServer.js';
import { devinMcpOff } from './providers/devin/devinMcpOff.js';
import { parseDevinMcpList } from './providers/devin/devinMcpServers.js';
import { droidOffSettings } from './providers/droid/droidOff.js';
import type { StartedLocalMcpResources } from './SessionLifecycle.js';
import {
  createHarness,
  queueLoad,
  requireLive,
  summary,
} from './testing/sessionLifecycleHarness.js';

const OWN = ['droidex-canvas', 'droidex-project', 'droidex-sessions'];

test('a server of its own that is switched off is closed and left out, except where the chat needs it', async () => {
  const targets = OWN.map((name) => ({
    owner: 'droidex' as const,
    harness: 'claude' as const,
    name,
  }));
  await mcpSwitches.set(targets, false);
  const start = async (
    kind: ProviderKind,
    purpose?: SessionPurpose,
    extra: Partial<StartedLocalMcpResources> = {},
  ) => {
    const closed: string[] = [];
    const servers = OWN.map((name) => ({
      close: async () => {
        closed.push(name);
      },
    })) as unknown as StartedLocalMcpResources['servers'];
    const configs = OWN.map((name) => ({
      name,
      type: 'http' as const,
      url: 'http://127.0.0.1:1',
      headers: [],
    }));
    const mcp = {
      servers,
      configs,
      ownedMcpServerNames: OWN,
      guidance: 'Suggest tasks.',
      ...extra,
    };
    const kept = await withoutSwitchedOff(mcp, kind, purpose);
    return { names: kept.configs.map(({ name }) => name), closed, guidance: kept.guidance };
  };
  try {
    assert.deepEqual(await start('claude'), {
      names: ['droidex-project'],
      closed: ['droidex-canvas', 'droidex-sessions'],
      guidance: undefined,
    });
    assert.deepEqual((await start('claude', 'design')).names, [
      'droidex-canvas',
      'droidex-project',
    ]);
    assert.deepEqual((await start('droid')).names, OWN);
    const botTools = 'home' as unknown as StartedLocalMcpResources['botTools'];
    assert.deepEqual((await start('claude', undefined, { botTools })).names, OWN);
    // The harness is never told of these: DROIDEX hands them over itself.
    assert.deepEqual(mcpSwitches.offFor('claude'), []);
  } finally {
    await mcpSwitches.set(targets, true);
  }
});

test('Droid’s servers stay out of a harness that opens a browser to sign in to them', async () => {
  const [own, shared] = ['droidex-sessions', 'sentry'].map((name) => ({
    name,
    type: 'http' as const,
    url: 'http://127.0.0.1:1',
    headers: [],
  }));
  const given = async (kind: ProviderKind) => {
    const mcp = { servers: [], configs: [own, shared], ownedMcpServerNames: [own.name] };
    return (await withoutSwitchedOff(mcp, kind, undefined)).configs;
  };
  assert.deepEqual(await given('copilot'), [own]);
  assert.deepEqual(await given('devin'), [own, shared]);
});

test('Codex is told to leave out a server, a plugin server and the ChatGPT apps', async () => {
  const targets = [
    { owner: 'codex' as const, harness: 'codex' as const, name: 'droidex-custom' },
    { owner: 'codex' as const, harness: 'codex' as const, name: 'removed-since' },
    {
      owner: 'codex' as const,
      harness: 'codex' as const,
      name: 'playwright',
      plugin: 'playwright@market',
    },
    { owner: 'codex' as const, harness: 'codex' as const, name: 'codex_apps' },
  ];
  await mcpSwitches.set(targets, false);
  try {
    // An override for a server Codex does not have would make a broken entry of it.
    assert.deepEqual(
      outsideServersOff({
        mcp_servers: { 'droidex-custom': {} },
        plugins: { 'playwright@market': {} },
      }),
      {
        config: {
          'mcp_servers.droidex-custom.enabled': false,
          plugins: { 'playwright@market': { mcp_servers: { playwright: { enabled: false } } } },
          'features.apps': false,
        },
      },
    );
  } finally {
    await mcpSwitches.set(targets, true);
  }
});

test("Droid and Devin read what is off from files of DROIDEX's own, never the user's", async () => {
  const config = mkdtempSync(join(tmpdir(), 'droidex-mcp-off-'));
  mkdirSync(join(config, '.factory'));
  writeFileSync(
    join(config, '.factory', 'mcp.json'),
    JSON.stringify({ mcpServers: { linear: { command: 'linear' } } }),
  );
  const userFile = join(config, 'devin', 'mcp_config.json');
  const userServers = JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app' } } });
  mkdirSync(join(config, 'devin'));
  writeFileSync(userFile, userServers);
  const targets = (['droid', 'devin'] as const).map((harness) => ({
    owner: harness === 'droid' ? ('shared' as const) : harness,
    ...(harness === 'droid' ? { project: config } : {}),
    harness,
    name: 'linear',
  }));
  await mcpSwitches.set(targets, false);
  try {
    const droid = JSON.parse(readFileSync(droidOffSettings(config) ?? '', 'utf8'));
    assert.equal(droid.mcp.mcpServers.linear.disabled, true);

    const { env } = devinMcpOff({ XDG_CONFIG_HOME: config });
    const devin = JSON.parse(
      readFileSync(join(env.XDG_CONFIG_HOME, 'devin', 'mcp_config.json'), 'utf8'),
    );
    assert.deepEqual(devin.mcpServers.linear, { url: 'https://mcp.linear.app', disabled: true });
    assert.equal(readFileSync(userFile, 'utf8'), userServers);
  } finally {
    await mcpSwitches.set(targets, true);
    rmSync(config, { recursive: true, force: true });
  }
  assert.equal(droidOffSettings(), undefined);
  assert.deepEqual(devinMcpOff({}), { args: [], env: {} });
});

test('a Devin server from a project file says it cannot be switched off', () => {
  const [user, project] = parseDevinMcpList(
    [
      '  • linear',
      '    Source: /home/me/.config/devin/mcp_config.json',
      '    URL: https://mcp.linear.app/mcp?key=1',
      '  ✗ db  (disabled)',
      '    Source: /work/shop/.mcp.json',
      '    Command: db-mcp',
    ].join('\n'),
  );
  assert.deepEqual(
    [user.name, user.status, user.url, user.fixed],
    ['linear', 'unchecked', 'https://mcp.linear.app/mcp', undefined],
  );
  assert.equal(project.status, 'disabled');
  assert.match(project.fixed ?? '', /project’s files/);
});

test('project switches only schedule restarts in the project and its subfolders', async () => {
  const h = createHarness([
    summary('root', 'p1', { cwd: '/repo' }),
    summary('child', 'p2', { cwd: '/repo/src' }),
    summary('sibling', 'p3', { cwd: '/repo-other' }),
  ]);
  const target = { owner: 'shared', harness: 'droid', project: '/repo', name: 'db' } as const;
  try {
    for (const [chat, provider] of [
      ['root', 'p1'],
      ['child', 'p2'],
      ['sibling', 'p3'],
    ]) {
      queueLoad(h, provider);
      await h.lifecycle.resume(chat);
    }
    await mcpSwitches.set([target], false);
    const chats = openChats(
      () => h.registry.liveSessionsSnapshot(),
      () => assert.fail('listed servers'),
    );
    chats.restartBehind();
    assert.deepEqual(chats.behind(), { chatsBehind: 2, chatsPendingRestart: 2 });
    const sibling = requireLive(h, 'sibling');
    assert.equal(await h.lifecycle.prepareTurn('sibling'), sibling);
  } finally {
    await mcpSwitches.set([target], true);
    await h.lifecycle.closeAll();
  }
});
