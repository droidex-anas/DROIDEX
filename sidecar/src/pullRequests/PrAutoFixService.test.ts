import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { assertValidBridgeCommand } from '../bridgeCommandValidation.js';
import { sessionsToolDisplay, shouldAutoApproveSessionsTool } from '../sessionsMcpPolicy.js';
import { deferred } from '../testing/deferred.js';
import {
  chatCommand,
  createSessionManagerTestContext,
} from '../testing/sessionManagerTestContext.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { openCodePermission } from '../providers/opencode/opencodePermissions.js';
import { claudeAutoFixHook } from '../providers/claude/claudePermissions.js';
import { startOutsideEndpoint } from '../secrets/outsideEndpoint.js';
import { createSecretsChannel } from '../secrets/secretsChannel.js';
import { EventEmitter } from 'node:events';
import { PrAutoFixService } from './PrAutoFixService.js';
import { PrAutoFixStore } from './prAutoFixStore.js';
import { prWatchTools } from './prWatchTools.js';

const id = 'chat';
const enable = { type: 'pr_autofix.set', enabled: true, appSessionId: id } as const;
const comment = (id: string, login = 'bot') => ({
  id,
  body: `issue-${id}`,
  updatedAt: 'now',
  author: { login },
});
const failure = {
  name: 'lint',
  status: 'COMPLETED',
  conclusion: 'FAILURE',
  detailsUrl: 'https://github.com/o/r/actions/runs/32/job/1',
};

async function fixture(
  t: TestContext,
  canRunOutsideWatch: (id: string, clientId: string | undefined) => boolean | undefined = () =>
    true,
) {
  const dir = await mkdtemp(join(tmpdir(), 'pr-watch-'));
  const view = {
    url: 'https://github.com/o/r/pull/1',
    number: 1,
    author: { login: 'owner' },
    state: 'OPEN',
    mergeable: 'UNKNOWN',
    isDraft: false,
    headRefOid: 'a',
    reviewDecision: null,
    statusCheckRollup: new Array<typeof failure>(),
  };
  const thread = {
    id: 't',
    path: 'app.ts',
    line: 12,
    isResolved: false,
    isOutdated: false,
    comments: { nodes: [comment('inline')] },
  };
  const pullRequest = {
    comments: { nodes: [comment('historic')] },
    reviews: { nodes: [{ ...comment('old'), state: 'COMMENTED' }] },
    reviewThreads: { nodes: new Array<typeof thread>() },
  };
  const prompts: string[] = [];
  const state = {
    target: id,
    botIds: new Set<string>(),
    busy: false,
    unknown: false,
    offline: false,
    settled: Promise.resolve(),
    beforeRead: Promise.resolve(),
    beforeReceipt: Promise.resolve(),
    delivered: deferred(),
    apiCalls: 0,
    reads: 0,
  };
  const create = () =>
    new PrAutoFixService(
      new PrAutoFixStore(dir),
      {
        cwd: () => dir,
        isBotSession: (target) => state.botIds.has(target),
        canRunOutsideWatch,
        emit: () => {},
        async deliver(target, prompt, current) {
          assert.equal(target, state.target);
          assert.ok(current());
          if (state.busy) return { status: 'busy', retryOn: 'target' };
          prompts.push(prompt);
          state.delivered.resolve();
          await state.beforeReceipt;
          if (state.unknown) return { status: 'unknown', error: 'Delivery uncertain' };
          return { status: 'accepted', settled: state.settled };
        },
      },
      async (args) => {
        if (state.offline) throw Object.assign(new Error(), { code: 'ENOENT' });
        if (args[0] === 'run') {
          assert.ok(args.includes('--log-failed'));
          return 'missing semicolon';
        }
        if (args[0] === 'api') state.apiCalls++;
        if (args[0] === 'api') return JSON.stringify({ data: { repository: { pullRequest } } });
        state.reads++;
        await state.beforeRead;
        return JSON.stringify(view);
      },
    );
  let service = create();
  t.after(async () => {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    dir,
    view,
    pullRequest,
    thread,
    state,
    prompts,
    get service() {
      return service;
    },
    async restart() {
      await service.close();
      service = create();
      service.start();
      await service.check(id);
    },
  };
}
test(
  'Auto-fix refuses gated permissions only while the scheduled turn owns the chat',
  { timeout: 10000 },
  async (t) => {
    const h = createSessionManagerTestContext();
    t.after(() => h.dispose());
    await h.create(chatCommand('watch', { autonomy: 'high', cwd: h.home }));
    const appSessionId = 'provider-1';
    const chat = h.provider.session(appSessionId);
    await chat.waitForPrompts(1);
    await h.waitForIdle();
    const gate = chat.deferNextStream();
    const delivery = h.deliverScheduledMessage(appSessionId, 'Watch', () => true, {
      autoFix: true,
    });
    await chat.waitForPrompts(2);
    const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
    const ask = (command: string) =>
      interactions.requestApproval({
        confirmationType: 'exec',
        request: {
          appSessionId,
          requestId: command,
          kind: 'exec',
          title: 'Run',
          detail: command,
          raw: { command },
          canAlwaysAllow: true,
        },
      });
    try {
      const hook = claudeAutoFixHook(interactions).hooks[0];
      const preToolUse = (toolName: string, toolInput: Record<string, unknown>) =>
        hook(
          {
            hook_event_name: 'PreToolUse',
            permission_mode: 'bypassPermissions',
            tool_name: toolName,
            tool_input: toolInput,
            tool_use_id: 'tool',
            session_id: appSessionId,
            cwd: h.home,
            transcript_path: '/unused',
          },
          'tool',
          { signal: new AbortController().signal },
        );
      const bash = (command: string) => preToolUse('Bash', { command });
      assert.match(JSON.stringify(await preToolUse('mcp__github__merge_pull_request', {})), /deny/);
      assert.deepEqual(await preToolUse('mcp__github__create_issue_comment', {}), {});
      assert.equal(await ask('npm run build'), 'proceed_once');
      assert.equal(await ask('git push origin feature'), 'proceed_once');
      assert.deepEqual(await bash('gh pr comment --body fixed'), {});
      assert.match(
        JSON.stringify(await bash('gh pr comment --body fixed && git reset --hard')),
        /deny/,
      );
      for (const command of [
        'gh pr merge',
        'git push --force',
        'git push -f',
        'git push --force-with-lease',
        'git reset --hard',
      ])
        assert.equal(await ask(command), 'refuse');
      assert.equal(
        h.events.filter(
          (event) => event.type === 'error' && event.message.startsWith('Auto-fix PR cannot'),
        ).length,
        5,
      );
      assert.equal(h.manager.interactions.hasPendingApproval(appSessionId), false);
      for (const [command, optionId] of [
        ['git push --force', 'no'],
        ['gh pr comment --body fixed', 'yes'],
        ['git status', 'yes'],
      ]) {
        const result = await openCodePermission(
          appSessionId,
          {
            sessionId: appSessionId,
            toolCall: { toolCallId: 'test', kind: 'execute', rawInput: { command } },
            options: [
              { kind: 'allow_once', optionId: 'yes', name: 'Allow' },
              { kind: 'reject_once', optionId: 'no', name: 'Deny' },
            ],
          },
          interactions,
          new AbortController().signal,
          { autonomy: 'high', interactionMode: 'auto' },
        );
        assert.deepEqual(result.outcome, { outcome: 'selected', optionId });
      }
      const turn = h.manager['registry'].getLive(appSessionId)?.turn;
      assert.ok(turn);
      const voice = turn.beginDelegatedTurn(Promise.resolve());
      assert.equal(
        interactions.requiresApprovalReview?.('exec', { command: 'gh pr merge' }),
        false,
      );
      turn.endDelegatedTurn();
      turn.releaseDelegatedTurn(voice);
    } finally {
      gate.resolve();
    }
    const receipt = await delivery;
    assert.equal(receipt.status, 'accepted');
    await receipt.settled;
    const ordinary = ask('gh pr merge');
    assert.equal(h.manager.interactions.hasPendingApproval(appSessionId), true);
    interactions.cancelPending();
    assert.equal(await ordinary, 'cancel');
  },
);

test('a restarted outside watch waits for main, and a chat edit cannot detach it from revocation', async (t) => {
  const ipc = new EventEmitter();
  let subscription = '';
  const endpoint = startOutsideEndpoint(
    createSecretsChannel({
      connected: true,
      on: ipc.on.bind(ipc),
      send(message) {
        if (typeof message === 'object' && message && 'id' in message)
          subscription = String(message.id);
        return true;
      },
    }),
    () => {},
    async () => [],
  );
  t.after(() => endpoint.close());
  let restarted = false;
  const p = await fixture(t, (_, client) => {
    if (!restarted) return true;
    assert.equal(client, 'test');
    const cap = endpoint.chatCap(client);
    return cap === 'pending' ? undefined : cap === 'medium';
  });
  await p.service.set(enable, { clientId: 'test', name: 'CLI', cap: () => 'medium' });
  await prWatchTools(() => id, undefined, p.service)[0].handler({ enabled: true, max_wakes: 7 });
  assert.equal(new PrAutoFixStore(p.dir).load()[0].outsideClientId, 'test');
  p.view.statusCheckRollup = [failure];
  restarted = true;
  await p.restart();
  assert.equal(p.service.status(id)?.enabled, true);
  assert.equal(p.prompts.length, 0);
  ipc.emit('message', {
    type: 'secrets.client-chat-access',
    clientId: 'test',
    chatAccess: 'medium',
  });
  ipc.emit('message', { type: 'secrets.result', id: subscription, ok: true, result: {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(endpoint.chatCap('test'), 'medium');
  await p.service.check(id);
  assert.equal(p.prompts.length, 1);
  ipc.emit('message', { type: 'secrets.client-revoked', clientId: 'test' });
  p.view.headRefOid = 'next';
  await p.service.check(id);
  assert.equal(p.service.status(id)?.enabled, false);
  assert.equal(p.prompts.length, 1);
});

test('an upgraded watch recognizes a previously seen failed check even after a rerun', async (t) => {
  const p = await fixture(t);
  await p.service.set(enable);
  const store = new PrAutoFixStore(p.dir);
  const [record] = store.load();
  record.seenFailedChecks = [JSON.stringify(['a', null, 'lint', 'old-url', 'FAILURE'])];
  await store.save(() => [record]);
  p.view.statusCheckRollup = [failure];
  await p.restart();
  assert.equal(p.prompts.length, 0);
  assert.equal(p.service.status(id)?.wakesUsed, 0);
});

test('legacy watches follow the outside starter until the user enables the watch', async (t) => {
  const h = createSessionManagerTestContext();
  t.after(() => h.dispose());
  const summary = sessionSummary({
    appSessionId: id,
    autonomy: 'medium',
    startedBy: { by: 'outside', clientId: 'test' },
  });
  t.mock.method(h.manager['registry'], 'resolveSummary', () => summary);
  const p = await fixture(t, (target, clientId) =>
    h.manager.canRunOutsideWatch(target, clientId, () => undefined),
  );
  await p.service.set(enable);
  const store = new PrAutoFixStore(p.dir);
  const [legacy] = store.load();
  delete legacy.userManaged;
  delete legacy.outsideClientId;
  await store.save(() => [legacy]);
  p.view.statusCheckRollup = [failure];
  await p.restart();
  assert.equal(p.service.status(id)?.enabled, false);
  assert.equal(p.prompts.length, 0);
  await p.service.set(enable);
  await p.service.set({ ...enable, maxWakes: 7 }, id);
  assert.equal(store.load()[0].userManaged, true);
  p.view.headRefOid = 'next';
  await p.restart();
  assert.equal(p.prompts.length, 2);
});

test('outside watches recheck revocation and lowered autonomy after restart', async (t) => {
  const h = createSessionManagerTestContext();
  t.after(() => h.dispose());
  const summary = sessionSummary({
    appSessionId: id,
    autonomy: 'medium',
    startedBy: { by: 'outside', clientId: 'test' },
  });
  t.mock.method(h.manager['registry'], 'resolveSummary', (target: string) =>
    target === id ? summary : undefined,
  );
  let cap: 'medium' | 'low' | undefined = 'medium';
  const p = await fixture(t, (target, clientId) =>
    h.manager.canRunOutsideWatch(target, clientId, () => cap),
  );
  const enableOutside = () =>
    prWatchTools(
      () => ({ clientId: 'test', name: 'agent', cap: () => cap }),
      { watchTarget: async () => {} },
      p.service,
    )[0].handler({ sessionId: id, enabled: true });
  p.view.statusCheckRollup = [failure];
  await enableOutside();
  assert.equal(p.prompts.length, 1);
  for (const lowered of ['low', undefined] as const) {
    cap = lowered;
    p.view.headRefOid = String(lowered);
    await p.restart();
    assert.equal(p.service.status(id)?.enabled, false);
    const count: number = p.prompts.length;
    cap = 'medium';
    await enableOutside();
    assert.equal(p.prompts.length, count + 1);
  }
  await p.service.set(enable);
  cap = undefined;
  p.view.headRefOid = 'user';
  await p.service.check(id);
  assert.equal(p.prompts.length, 4);
});

test('red CI, conflict and current inline feedback coalesce and deduplicate across restart', async (t) => {
  const p = await fixture(t);
  p.view.statusCheckRollup = [failure];
  p.view.mergeable = 'CONFLICTING';
  p.pullRequest.reviewThreads.nodes.push(p.thread);
  const watch = await p.service.set(enable);
  assert.equal(watch?.wakesUsed, 1);
  assert.equal(watch?.unresolvedThreads, 1);
  assert.match(p.prompts[0], /missing semicolon/);
  assert.match(p.prompts[0], /Merge conflict/);
  assert.match(p.prompts[0], /app.ts/);
  assert.doesNotMatch(p.prompts[0], /issue-historic|issue-old/);
  await p.restart();
  assert.equal(p.prompts.length, 1);
  p.thread.comments.nodes.push(comment('self', 'owner'));
  await p.service.check(id);
  assert.equal(p.prompts.length, 1);
  p.thread.comments.nodes.push(comment('reply', 'reviewer'));
  await p.service.check(id);
  assert.match(p.prompts[1], /issue-reply/);
  assert.doesNotMatch(p.prompts[1], /issue-inline|issue-self|missing semicolon/);
  p.view.headRefOid = 'b';
  await p.service.check(id);
  assert.equal(p.prompts.length, 3);
  assert.match(p.prompts[2], /Merge conflict/);
});
test('busy and failed polls retain new bot, human and review feedback until one accepted turn', async (t) => {
  const p = await fixture(t);
  await p.service.set(enable);
  p.state.busy = true;
  p.pullRequest.comments.nodes.push(comment('human', 'reviewer'), comment('self', 'owner'));
  await p.service.check(id);
  assert.equal(p.service.status(id)?.wakesUsed, 0);
  p.pullRequest.comments.nodes = [];
  p.state.offline = true;
  assert.match((await p.service.check(id))?.lastError ?? '', /GitHub CLI/);
  p.state.offline = false;
  p.state.busy = false;
  p.pullRequest.comments.nodes.push(comment('cubic'));
  p.pullRequest.reviews.nodes.push({ ...comment('review'), state: 'CHANGES_REQUESTED' });
  await Promise.all([p.service.check(id), p.service.check(id)]);
  await p.service.check(id);
  assert.equal(p.prompts.length, 1);
  for (const word of ['human', 'cubic', 'review'])
    assert.ok(p.prompts[0].includes('issue-' + word));
  assert.doesNotMatch(p.prompts[0], /issue-self|issue-historic/);
});
test('pending delivery resumes on availability, shows fixing until settlement and cancels stale polls', async (t) => {
  const p = await fixture(t);
  p.state.busy = true;
  p.view.statusCheckRollup = [failure];
  await p.service.set(enable);
  const turn = deferred();
  p.state.settled = turn.promise;
  p.state.busy = false;
  p.service.available(id);
  assert.equal((await p.service.check(id))?.status, 'fixing');
  p.pullRequest.comments.nodes.push(comment('during'));
  await p.service.check(id);
  assert.equal(p.prompts.length, 1);
  p.pullRequest.comments.nodes = [];
  turn.resolve();
  await turn.promise;
  assert.equal(p.service.status(id)?.status, 'watching');
  await p.service.check(id);
  assert.match(p.prompts[1], /issue-during/);
  const waiting = deferred();
  p.state.beforeRead = waiting.promise;
  p.view.headRefOid = 'b';
  const calls = p.state.apiCalls;
  const poll = p.service.check(id);
  await p.service.remove(id);
  waiting.resolve();
  await poll;
  assert.equal(p.state.apiCalls, calls);
  assert.equal(p.service.status(id), null);
  assert.equal(p.prompts.length, 2);
});
test('a late acceptance counts once after disable, re-enable and a cap change', async (t) => {
  const p = await fixture(t);
  const receipt = deferred();
  p.state.beforeReceipt = receipt.promise;
  p.view.statusCheckRollup = [failure];
  const first = p.service.set(enable);
  await p.state.delivered.promise;
  await p.service.set({ ...enable, enabled: false });
  const next = p.service.set({ ...enable, maxWakes: 2, prUrl: p.view.url + '/' });
  const check = p.service.check(id);
  receipt.resolve();
  await Promise.all([first, next, check]);
  await p.restart();
  assert.equal(p.prompts.length, 1);
  assert.equal(p.service.status(id)?.wakesUsed, 1);
  await p.service.set({ ...enable, prUrl: p.view.url + '/?tab=checks#top' });
  assert.equal(p.prompts.length, 1);
  assert.equal(p.service.status(id)?.maxWakes, 2);
  p.view.statusCheckRollup = [{ ...failure, detailsUrl: failure.detailsUrl + '2' }];
  assert.equal((await p.service.check(id))?.wakesUsed, 1);
  assert.equal(p.prompts.length, 1);
  p.view.headRefOid = 'next';
  assert.equal((await p.service.check(id))?.status, 'paused');
  assert.equal(p.prompts.length, 2);
  await p.service.set({ ...enable, enabled: false });
  p.view.url = 'https://github.com/o/r/pull/2';
  p.view.number = 2;
  assert.equal((await p.service.set(enable))?.wakesUsed, 1);
  assert.match(p.prompts[2], /pull\/2/);
});

test('a late unknown receipt pauses the replacement watch across restart', async (t) => {
  const p = await fixture(t);
  const receipt = deferred();
  p.state.beforeReceipt = receipt.promise;
  p.state.unknown = true;
  p.view.statusCheckRollup = [failure];
  const first = p.service.set(enable);
  await p.state.delivered.promise;
  const next = p.service.set({ ...enable, maxWakes: 2, prUrl: p.view.url + '/' });
  receipt.resolve();
  await Promise.all([first, next]);
  await p.restart();
  assert.equal(p.service.status(id)?.pausedReason, 'Delivery uncertain');
  assert.equal(p.prompts.length, 1);
});

test('branch discovery and an explicit URL both transfer a watch without replaying its failure', async (t) => {
  const p = await fixture(t);
  const receipt = deferred();
  const turn = deferred();
  p.state.beforeReceipt = receipt.promise;
  p.state.settled = turn.promise;
  p.view.statusCheckRollup = [failure];
  const first = p.service.set(enable);
  await p.state.delivered.promise;

  try {
    p.state.target = 'branch-chat';
    await p.service.set({ ...enable, appSessionId: 'branch-chat' });
    assert.equal(p.service.status(id)?.enabled, false);
    assert.equal(p.service.status(id)?.lastError, 'Now watched from another chat');
    assert.equal(p.prompts.length, 1);
  } finally {
    receipt.resolve();
  }
  await first;
  assert.equal(p.service.status('branch-chat')?.status, 'fixing');

  p.state.target = 'url-chat';
  const prUrl = 'https://github.com/O/R/pull/1/?tab=checks';
  await p.service.set({ ...enable, appSessionId: 'url-chat', prUrl });
  assert.equal(p.service.status('branch-chat')?.enabled, false);
  assert.equal(p.service.status('url-chat')?.status, 'fixing');
  assert.equal(p.service.watching(prUrl), true);
  assert.equal(p.service.status('url-chat')?.wakesUsed, 1);

  turn.resolve();
  await p.service.check('url-chat');
  assert.equal(p.prompts.length, 1);
  p.view.headRefOid = 'next';
  await p.service.check('url-chat');
  assert.equal(p.prompts.length, 2);
  assert.equal(p.service.status('url-chat')?.wakesUsed, 2);
  await p.restart();
  await p.service.check('url-chat');
  assert.equal(p.prompts.length, 2);
});

test('five distinct conflicting heads pause until explicit resume', async (t) => {
  const p = await fixture(t);
  p.view.mergeable = 'CONFLICTING';
  await p.service.set(enable);
  for (let i = 1; i <= 5; i++) {
    p.view.headRefOid = String(i);
    await p.service.check(id);
  }
  assert.equal(p.prompts.length, 5);
  assert.equal(p.service.status(id)?.pausedReason, 'Reached 5 auto-fix wakes');
  p.view.mergeable = 'MERGEABLE';
  const resumed = await p.service.set({ ...enable, resetCap: true });
  assert.equal(resumed?.wakesUsed, 0);
  assert.equal(resumed?.status, 'watching');
});
for (const state of ['MERGED', 'CLOSED'])
  test(`stops on ${state} without dispatch`, async (t) => {
    const p = await fixture(t);
    await p.service.set(enable);
    p.view.state = state;
    p.view.statusCheckRollup.push(failure);
    assert.equal((await p.service.check(id))?.enabled, false);
    await p.service.check(id);
    assert.equal(p.state.reads, 2);
    assert.equal(p.prompts.length, 0);
  });
test('ordinary and outside MCP watch commands respect target scope and wake limits', async (t) => {
  const p = await fixture(t);
  const sidebar = {
    async watchTarget(_from: unknown, target: string) {
      if (target !== id) throw new Error('hidden');
    },
  };
  const [set, status] = prWatchTools(() => id, sidebar, p.service);
  for (const tool of [set, status]) {
    const result = await tool.handler({
      sessionId: 'another',
      ...(tool === set ? { enabled: true } : {}),
    });
    assert.match(JSON.stringify(result), /can only control this chat's own watch/);
  }
  assert.equal(set.name, 'pr_watch_set');
  assert.equal(status.name, 'pr_watch_status');
  await set.handler({ enabled: true, max_wakes: 2 });
  assert.equal(p.service.status(id)?.maxWakes, 2);
  const result = await status.handler({ check_now: true });
  assert.match(JSON.stringify(result), /wakesRemaining/);
  assert.equal(p.state.reads, 2);
  const [outside] = prWatchTools(
    () => ({ clientId: 'test', name: 'test', cap: () => 'low' }),
    sidebar,
    p.service,
  );
  await outside.handler({ sessionId: 'hidden', enabled: false });
  assert.equal(p.service.status(id)?.enabled, true);
  await outside.handler({ sessionId: id, enabled: false });
  assert.equal(p.service.status(id)?.enabled, false);
  await assert.rejects(assertValidBridgeCommand({ ...enable, maxWakes: 11 }));
  await assert.rejects(assertValidBridgeCommand({ ...enable, prUrl: '--help' }));
  assert.ok(shouldAutoApproveSessionsTool('droidex-sessions', set.name, 'low', false, {}, id));
  assert.ok(
    !shouldAutoApproveSessionsTool(
      'droidex-sessions',
      set.name,
      'low',
      false,
      { sessionId: 'other' },
      id,
    ),
  );
  for (const input of [undefined, null, [], { sessionId: 'other' }])
    assert.ok(
      !shouldAutoApproveSessionsTool('droidex-sessions', status.name, 'off', false, input, id),
    );
  assert.ok(shouldAutoApproveSessionsTool('droidex-sessions', status.name, 'off', false, {}, id));
  assert.deepEqual(
    sessionsToolDisplay('droidex-sessions', set.name, {
      enabled: true,
      pr: 12,
      max_wakes: 3,
      reset_cap: true,
    }),
    { title: 'Enable Auto-fix PR', detail: 'PR: #12\nMax wakes: 3\nReset cap: yes' },
  );
  assert.equal(
    sessionsToolDisplay('droidex-sessions', set.name, { enabled: false })?.title,
    'Disable Auto-fix PR',
  );
  for (const tool of [set, status]) {
    const approve = (level?: string, unattended = false) =>
      shouldAutoApproveSessionsTool(
        'droidex-sessions',
        tool.name,
        level,
        unattended,
        { check_now: true },
        id,
      );
    assert.ok(!approve('off') && !approve() && !approve('high', true));
    assert.ok(approve('low') && approve('medium') && approve('high'));
  }
});

test('settled watches poll every three minutes, pending checks every minute, disabled watches never poll', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 13) });
  const p = await fixture(t);
  await p.service.set(enable);
  t.mock.timers.tick(179999);
  assert.equal(p.state.reads, 1);
  p.view.statusCheckRollup.push({ ...failure, status: 'IN_PROGRESS', conclusion: '' });
  t.mock.timers.tick(1);
  assert.equal(p.state.reads, 2);
  await p.service.check(id);
  t.mock.timers.tick(60000);
  assert.equal(p.state.reads, 3);
  await p.service.set({ ...enable, enabled: false });
  t.mock.timers.tick(180000);
  assert.equal(p.state.reads, 3);
  assert.equal(p.prompts.length, 0);
});

test('a chat the Bot now owns keeps its watch out of reach: not shown, polled or changed', async (t) => {
  const p = await fixture(t);
  await p.service.set(enable);
  const reads = p.state.reads;
  p.state.botIds.add(id);
  assert.equal(p.service.status(id), null);
  assert.deepEqual(p.service.snapshot(), []);
  assert.equal(await p.service.check(id), null);
  assert.equal(p.state.reads, reads);
  await assert.rejects(p.service.set({ ...enable, enabled: false }), /Bot manages this chat/);
});

test('a poll in flight and a claim from another chat leave a watch alone once the Bot owns its chat', async (t) => {
  const p = await fixture(t);
  await p.service.set(enable);
  const checkedAt = p.service.status(id)?.lastCheckedAt;
  const read = deferred();
  p.state.beforeRead = read.promise;
  p.view.statusCheckRollup = [failure];
  const reads = p.state.reads;
  const polling = p.service.check(id);
  while (p.state.reads === reads) await new Promise(setImmediate);
  p.state.botIds.add(id);
  read.resolve();
  await polling;

  p.state.target = 'other';
  await p.service.set({ ...enable, appSessionId: 'other' });
  p.state.botIds.clear();
  const watch = p.service.status(id);
  assert.ok(watch);
  assert.equal(watch.enabled, true);
  assert.equal(watch.lastCheckedAt, checkedAt);
  assert.equal(watch.wakesUsed, 0);
});

test('unreadable watch data cannot crash startup or get overwritten by a new watch', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pr-watch-invalid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'pr-autofix.json');
  await writeFile(file, '{');
  const service = new PrAutoFixService(
    new PrAutoFixStore(dir),
    {
      cwd: () => dir,
      isBotSession: () => false,
      emit: () => {},
      canRunOutsideWatch: () => assert.fail('No outside watch'),
      deliver: async () => assert.fail('No delivery'),
    },
    async () => assert.fail('No polling'),
  );
  service.start();
  const result = await service.set(enable);
  assert.equal(result?.status, 'paused');
  await assert.rejects(service.remove(id), /unreadable/);
  await assert.rejects(service.set({ ...enable, enabled: false }), /unreadable/);
  assert.deepEqual(service.status(id), result);
  assert.equal(await readFile(file, 'utf8'), '{');
  await service.close();
});
