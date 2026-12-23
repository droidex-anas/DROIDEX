import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SdkMcpServer } from '@factory/droid-sdk/node';
import type { Autonomy, BotToolRole, BotToolSet } from '@droidex/protocol';
import { botToolSet, botToolSetOf, createBotMcpServer } from '../../bot/botMcpServer.js';
import { BOT_THREAD_CONFIG } from './codexApprovals.js';
import { CodexSession } from './codexSession.js';
import { fakeClient } from './codexTestSupport.js';
import { turnStartParams } from './codexTurn.js';

const BROWSER = new SdkMcpServer({ name: 'droidex-browser', tools: [] });
const COMPUTER = new SdkMcpServer({ name: 'droidex-computer', tools: [] });
const AUTONOMIES: Autonomy[] = ['off', 'low', 'medium', 'high'];
const WORKTREE_ONLY = {
  type: 'workspaceWrite',
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: true,
  excludeSlashTmp: true,
};

// What Codex reports a thread runs under: the user's config here widens the
// sandbox and lets its own reviewer answer approvals, unless overridden.
function nativeSettings(params: Record<string, unknown>) {
  const config = (params.config ?? {}) as Record<string, unknown>;
  const pinned = (key: string, fallback: unknown) =>
    config[`sandbox_workspace_write.${key}`] ?? fallback;
  return {
    cwd: params.cwd,
    approvalPolicy: params.approvalPolicy,
    approvalsReviewer: params.approvalsReviewer ?? 'auto_review',
    sandbox:
      params.sandbox === 'read-only'
        ? { type: 'readOnly', networkAccess: false }
        : {
            type: 'workspaceWrite',
            writableRoots: pinned('writable_roots', ['/Users/me']),
            networkAccess: pinned('network_access', true),
            excludeTmpdirEnvVar: pinned('exclude_tmpdir_env_var', false),
            excludeSlashTmp: pinned('exclude_slash_tmp', false),
          },
  };
}

function botSession(
  role: BotToolRole,
  autonomy: Autonomy,
  options: {
    botTools?: BotToolSet;
    servers?: SdkMcpServer[];
    answer?: (params: Record<string, unknown>) => object;
    layers?: object[];
  } = {},
) {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  let asked = 0;
  const { client, notifications, requests } = fakeClient((method, params) => {
    if (method === 'config/read')
      return {
        config: { mcp_servers: { mine: { command: 'x' } } },
        layers: params.includeLayers ? (options.layers ?? []) : null,
      };
    if (method === 'turn/start') {
      sent.push({ method, params });
      return { turn: { id: 'turn-1' } };
    }
    if (method === 'thread/settings/update') {
      sent.push({ method, params });
      return {};
    }
    if (method !== 'thread/start' && method !== 'thread/resume') return undefined;
    sent.push({ method, params });
    return {
      thread: { id: 'thread-1' },
      model: 'model',
      ...(options.answer ?? nativeSettings)(params),
    };
  });
  const session = new CodexSession({
    appSessionId: 'bot-1',
    client,
    cwd: '/workspace',
    autonomy,
    botTools: options.botTools ?? botToolSet(role),
    inAppMcpServers: options.servers ?? [createBotMcpServer(role), BROWSER, COMPUTER],
    model: {},
    interactions: {
      requestApproval: () => {
        asked += 1;
        return Promise.resolve('cancel');
      },
      requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
      isActive: () => true,
      cancelPending: () => undefined,
    },
  });
  return { session, sent, notifications, requests, asked: () => asked };
}

function expectedOpen(role: BotToolRole, autonomy: Autonomy) {
  if (role !== 'writer') return { sandbox: 'read-only', approvalPolicy: 'never' };
  if (autonomy === 'off') return { sandbox: 'read-only', approvalPolicy: 'untrusted' };
  if (autonomy === 'low') return { sandbox: 'workspace-write', approvalPolicy: 'untrusted' };
  return { sandbox: 'workspace-write', approvalPolicy: 'on-request' };
}

test('every Bot role opens contained on start and resume, at every autonomy', async () => {
  for (const role of ['home', 'reader', 'writer'] as const)
    for (const autonomy of AUTONOMIES) {
      const { session, sent } = botSession(role, autonomy);
      await session.open();
      await session.open('thread-1');
      assert.deepEqual(
        sent.map(({ method }) => method),
        ['thread/start', 'thread/resume'],
      );
      for (const { params } of sent) {
        assert.deepEqual(
          { sandbox: params.sandbox, approvalPolicy: params.approvalPolicy },
          expectedOpen(role, autonomy),
          `${role} ${autonomy}`,
        );
        assert.equal(params.approvalsReviewer, 'user');
        // Every user server, hook, plugin and app is off; the sandbox pins hold.
        assert.deepEqual(params.config, {
          'mcp_servers.mine.enabled': false,
          ...BOT_THREAD_CONFIG,
        });
      }
      const declared = sent[0]?.params.dynamicTools as { name: string }[];
      assert.deepEqual(
        declared.map(({ name }) => name),
        ['droidex_bot', 'droidex_browser', 'droidex_computer'],
      );
    }
});

test('a Bot thread Codex reports opening with another reviewer, a wider sandbox or another folder is refused', async () => {
  const answers = [
    (params: Record<string, unknown>) => ({
      ...nativeSettings(params),
      approvalsReviewer: 'auto_review',
    }),
    (params: Record<string, unknown>) => ({
      ...nativeSettings(params),
      sandbox: { ...WORKTREE_ONLY, networkAccess: true },
    }),
    (params: Record<string, unknown>) => ({ ...nativeSettings(params), cwd: '/elsewhere' }),
  ];
  for (const answer of answers)
    for (const resumeId of [undefined, 'thread-1']) {
      const { session } = botSession('writer', 'high', { answer });
      await assert.rejects(session.open(resumeId), /did not open this Bot chat/);
    }
});

test('a Bot thread opens only while it declares the tool set it launched with, and beside it at most the browser and computer use', async () => {
  const cases: { role: BotToolRole; botTools?: BotToolSet; servers?: SdkMcpServer[] }[] = [
    { role: 'home', botTools: 'home-00000000' },
    { role: 'writer', servers: [] },
    { role: 'reader', servers: [createBotMcpServer('home')] },
    {
      role: 'reader',
      servers: [createBotMcpServer('reader'), new SdkMcpServer({ name: 'other', tools: [] })],
    },
  ];
  for (const { role, ...options } of cases)
    for (const resumeId of [undefined, 'thread-1']) {
      const { session, sent } = botSession(role, 'medium', options);
      await assert.rejects(session.open(resumeId), /other than the ones it launched with/);
      assert.deepEqual(sent, []);
    }
  // A computer without computer use opens the same thread.
  const { session, sent } = botSession('home', 'medium', {
    servers: [createBotMcpServer('home'), BROWSER],
  });
  await session.open('thread-1');
  assert.equal(sent.length, 1);
});

test("a Bot tool set's hash covers every field Codex receives", async () => {
  const { session, sent } = botSession('reader', 'medium');
  await session.open();
  const [declared] = sent[0]?.params.dynamicTools as { tools: object[] }[];
  const eager = {
    ...declared,
    tools: declared.tools.map((tool) => ({ ...tool, deferLoading: false })),
  };
  assert.notEqual(botToolSetOf('reader', eager), botToolSet('reader'));
});

test('a Bot chat does not open where Codex would load execution rules', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'bot-rules-'));
  const rules = join(home, 'rules', 'default.rules');
  await mkdir(join(home, 'rules'));
  await writeFile(rules, 'prefix_rule(pattern=["git"], decision="allow")\n');
  t.after(async () => {
    await unlink(rules);
    await rmdir(join(home, 'rules'));
    await rmdir(home);
  });
  const layers = [
    { name: { type: 'project', dotCodexFolder: join(home, 'no-rules') } },
    { name: { type: 'user', file: join(home, 'config.toml'), profile: null } },
  ];
  for (const resumeId of [undefined, 'thread-1']) {
    const { session, sent } = botSession('reader', 'medium', { layers });
    await assert.rejects(session.open(resumeId), (error: Error) => error.message.includes(rules));
    assert.deepEqual(sent, []);
  }
});

test('a Bot session refuses a permissions grant without asking: Codex would keep it past one action', async () => {
  const bot = botSession('writer', 'medium');
  await bot.session.open('thread-1');
  const reply = await bot.requests.get('item/permissions/requestApproval')?.({
    threadId: 'thread-1',
    turnId: 'turn-1',
    itemId: 'grant',
    permissions: { network: { enabled: true } },
  });
  assert.deepEqual(reply, { permissions: {}, scope: 'turn' });
  assert.equal(bot.asked(), 0);
  await bot.session.close();
});

test("Codex never accepts a Bot session's escalation on its own, at any autonomy", async () => {
  for (const role of ['home', 'writer'] as const)
    for (const autonomy of AUTONOMIES) {
      const bot = botSession(role, autonomy);
      await bot.session.open('thread-1');
      void bot.session.stream('go').next();
      await new Promise((resolve) => setImmediate(resolve));
      bot.notifications.get('turn/started')?.({ threadId: 'thread-1', turn: { id: 'turn-1' } });
      const decision = await bot.requests.get('item/commandExecution/requestApproval')?.({
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'exec',
        command: 'curl example.com',
      });
      assert.deepEqual(decision, { decision: 'cancel' }, `${role} ${autonomy}`);
      assert.equal(bot.asked(), 1);
      await bot.session.close();
    }
});

test("a Bot writer's turns and thread settings keep the user as reviewer and the worktree as its only writable root", async () => {
  for (const autonomy of AUTONOMIES) {
    const turn = turnStartParams('thread-1', 'go', undefined, {
      autonomy,
      role: 'writer',
      model: {},
    });
    assert.equal(turn.approvalsReviewer, 'user');
    assert.deepEqual(
      turn.sandboxPolicy,
      autonomy === 'off' ? { type: 'readOnly', networkAccess: false } : WORKTREE_ONLY,
    );
  }
  const { session, sent } = botSession('writer', 'high');
  await session.open('thread-1');
  await session.setAutonomy('medium');
  const update = sent.find(({ method }) => method === 'thread/settings/update')?.params;
  assert.equal(update?.approvalsReviewer, 'user');
  assert.deepEqual(update?.sandboxPolicy, WORKTREE_ONLY);

  // An ordinary chat keeps its configured reviewer and temporary folders.
  const ordinary = turnStartParams('thread-1', 'go', undefined, { autonomy: 'medium', model: {} });
  assert.equal('approvalsReviewer' in ordinary, false);
  assert.deepEqual(ordinary.sandboxPolicy, {
    ...WORKTREE_ONLY,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  });
});
