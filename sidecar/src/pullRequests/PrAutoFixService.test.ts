import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { assertValidBridgeCommand } from '../bridgeCommandValidation.js';
import { shouldAutoApproveSessionsTool } from '../sessionsMcpPolicy.js';
import { deferred } from '../testing/deferred.js';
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

async function fixture(t: TestContext) {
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
    busy: false,
    offline: false,
    settled: Promise.resolve(),
    beforeRead: Promise.resolve(),
    reads: 0,
  };
  const create = () =>
    new PrAutoFixService(
      new PrAutoFixStore(dir),
      {
        cwd: () => dir,
        emit: () => {},
        async deliver(target, prompt, current) {
          assert.equal(target, id);
          assert.ok(current());
          if (state.busy) return { status: 'busy', retryOn: 'target' };
          prompts.push(prompt);
          return { status: 'accepted', settled: state.settled };
        },
      },
      async (args) => {
        if (state.offline) throw Object.assign(new Error(), { code: 'ENOENT' });
        if (args[0] === 'run') {
          assert.ok(args.includes('--log-failed'));
          return 'missing semicolon';
        }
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
  turn.resolve();
  await turn.promise;
  assert.equal(p.service.status(id)?.status, 'watching');
  const waiting = deferred();
  p.state.beforeRead = waiting.promise;
  p.view.headRefOid = 'b';
  const poll = p.service.check(id);
  await p.service.remove(id);
  waiting.resolve();
  await poll;
  assert.equal(p.service.status(id), null);
  assert.equal(p.prompts.length, 1);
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
  assert.ok(shouldAutoApproveSessionsTool('droidex-sessions', status.name, 'off'));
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

test('unreadable watch data cannot crash startup or get overwritten by a new watch', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pr-watch-invalid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'pr-autofix.json');
  await writeFile(file, '{');
  const service = new PrAutoFixService(
    new PrAutoFixStore(dir),
    {
      cwd: () => dir,
      emit: () => {},
      deliver: async () => assert.fail('No delivery'),
    },
    async () => assert.fail('No polling'),
  );
  service.start();
  const result = await service.set(enable);
  assert.equal(result?.status, 'paused');
  assert.equal(await readFile(file, 'utf8'), '{');
  await service.close();
});
