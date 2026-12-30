import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { PrWatch, PrWatchMode } from '@droidex/protocol';
import { assertValidBridgeCommand } from '../bridgeCommandValidation.js';
import { claudeAutoFixHook } from '../providers/claude/claudePermissions.js';
import { openCodePermission } from '../providers/opencode/opencodePermissions.js';
import { startOutsideEndpoint } from '../secrets/outsideEndpoint.js';
import { createSecretsChannel } from '../secrets/secretsChannel.js';
import { shouldAutoApproveSessionsTool } from '../sessionsMcpPolicy.js';
import { deferred } from '../testing/deferred.js';
import {
  chatCommand,
  createSessionManagerTestContext,
} from '../testing/sessionManagerTestContext.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { PrWatchService } from './PrWatchService.js';
import { PrWatchStore } from './prWatchStore.js';
import { prWatchTools } from './prWatchTools.js';

const id = 'chat';
const url = 'https://github.com/o/r/pull/1';
const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 22, 9);
const at = (time: number) => new Date(time).toISOString();

/** One PR on a fake GitHub, and a chat that takes prompts, on a clock the test moves. */
async function fixture(
  t: TestContext,
  canRunOutsideWatch: (id: string, clientId: string | undefined) => boolean | undefined = () =>
    true,
) {
  const dir = await mkdtemp(join(tmpdir(), 'pr-watch-'));
  const clock = { now: START };
  const github = {
    state: 'OPEN',
    head: 'a',
    committedAt: START - 60 * MINUTE,
    mergeable: 'MERGEABLE',
    reviewDecision: null as string | null,
    checks: [check('build', null)],
    comments: new Array<ReturnType<typeof said>>(),
    reviews: new Array<ReturnType<typeof said> & { state: string }>(),
    inline: new Array<ReturnType<typeof said>>(),
  };
  const gh = { offline: false, probes: 0, reads: 0 };
  const chat = {
    folder: dir as string | null | undefined,
    busy: false,
    unknown: false,
    fixing: false,
    opening: Promise.resolve(),
    /** Takes the wake in a real session instead. */
    deliver: undefined as ConstructorParameters<typeof PrWatchService>[1]['deliver'] | undefined,
    settled: Promise.resolve(),
    prompts: new Array<string>(),
    targets: new Array<string>(),
  };
  const events = new Array<PrWatch | null>();
  const pullRequest = () => ({
    commits: { nodes: [{ commit: { committedDate: at(github.committedAt) } }] },
    comments: { nodes: github.comments },
    reviews: { nodes: github.reviews },
    reviewThreads: {
      nodes: github.inline.map((comment) => ({
        id: `thread-${comment.id}`,
        path: 'app.ts',
        line: 12,
        isResolved: false,
        isOutdated: false,
        comments: { nodes: [comment] },
      })),
    },
  });
  const create = () =>
    new PrWatchService(
      new PrWatchStore(dir),
      {
        cwd: () => chat.folder,
        canRunOutsideWatch,
        wakesForOpened: () => true,
        isAutoFixTurn: () => chat.fixing,
        emit: (event) => {
          if (event.type === 'pr_watch.updated') events.push(event.watch);
        },
        async deliver(target, prompt, isCurrent) {
          assert.ok(isCurrent());
          if (chat.deliver) return chat.deliver(target, prompt, isCurrent);
          await chat.opening;
          if (!isCurrent()) return { status: 'cancelled' };
          if (chat.busy) return { status: 'busy', retryOn: 'target' };
          chat.targets.push(target);
          chat.prompts.push(prompt);
          if (chat.unknown) return { status: 'unknown', error: 'Delivery uncertain' };
          return { status: 'accepted', settled: chat.settled };
        },
      },
      async (args) => {
        if (gh.offline) throw Object.assign(new Error(), { code: 'ENOENT' });
        if (args[0] === 'run') return 'missing semicolon';
        if (args[0] === 'pr') {
          gh.reads++;
          return JSON.stringify({
            url,
            number: 1,
            title: 'A change',
            author: { login: 'owner' },
            state: github.state,
            mergeable: github.mergeable,
            isDraft: false,
            headRefOid: github.head,
            reviewDecision: github.reviewDecision,
            statusCheckRollup: github.checks,
          });
        }
        const query = args.find((arg) => arg.startsWith('query=')) ?? '';
        if (!query.includes('...Probe'))
          return JSON.stringify({ data: { repository: { pullRequest: pullRequest() } } });
        gh.probes++;
        // Like GitHub, it answers only what was asked, so a change nobody asked about goes unseen.
        const probe = {
          state: github.state,
          headRefOid: github.head,
          mergeable: github.mergeable,
          reviewDecision: github.reviewDecision,
          updatedAt: [github.comments, github.reviews, github.inline],
          checks: github.checks.map(({ conclusion, detailsUrl }) => ({
            conclusion,
            ...(query.includes('databaseId') && { detailsUrl }),
          })),
        };
        return JSON.stringify({
          data: Object.fromEntries(
            [...query.matchAll(/(p\d+):/g)].map(([, key]) => [key, { pullRequest: probe }]),
          ),
        });
      },
      () => clock.now,
    );
  let service = create();
  t.after(async () => {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  });
  // A wake runs beside the check that found its news.
  const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    dir,
    github,
    gh,
    chat,
    events,
    get service() {
      return service;
    },
    get watch() {
      return service.status(id)[0] as PrWatch | undefined;
    },
    async set(mode: PrWatchMode, more: Partial<Parameters<PrWatchService['set']>[0]> = {}) {
      await service.set({ appSessionId: id, mode, prUrl: url, ...more });
      await settle();
    },
    /** Moves the clock and lets the watcher look again. */
    async after(minutes: number) {
      clock.now += minutes * MINUTE;
      await service.check();
      await settle();
    },
    async restart() {
      await service.close();
      service = create();
      service.start();
      await service.check();
      await settle();
    },
    settle,
    now: () => clock.now,
  };
}

function said(commentId: string, time = START, login = 'reviewer') {
  return {
    id: commentId,
    body: `says-${commentId}`,
    updatedAt: at(time),
    author: { login, __typename: 'User' },
    authorAssociation: 'NONE',
  };
}

function check(name: string, conclusion: string | null, time = START - 10 * MINUTE, job = 1) {
  return {
    name,
    status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
    conclusion,
    startedAt: at(time),
    completedAt: conclusion ? at(time) : null,
    detailsUrl: `https://github.com/o/r/actions/runs/32/job/${String(job)}`,
  };
}

test('a followed PR tells its chats without starting a turn, and costs one request for all of them', async (t) => {
  const p = await fixture(t);
  p.github.checks = [check('lint', 'SUCCESS')];
  await p.set('notify');
  await p.set('notify', { appSessionId: 'other' });
  assert.deepEqual(p.watch?.chats, [id, 'other']);
  assert.equal(p.watch?.newsAt, undefined, 'existing activity is not news');
  const { reads, probes } = p.gh;
  await p.after(5);
  assert.deepEqual([p.gh.probes, p.gh.reads], [probes + 1, reads]);
  p.github.checks = [check('lint', 'FAILURE')];
  await p.after(5);
  assert.equal(p.gh.reads, reads + 1);
  assert.equal(p.watch?.checks?.failed, 1);
  assert.equal(p.watch?.newsAt, p.now());
  assert.deepEqual(p.chat.prompts, []);
  await p.set('off');
  assert.deepEqual(p.service.status(id), []);
  assert.equal(p.service.status('other').length, 1);
  await p.set('off', { appSessionId: 'other' });
  assert.equal(p.events.at(-1), null);
});

test('Auto-fix waits for every check and for reviewers to go quiet, then wakes the chat once', async (t) => {
  const p = await fixture(t);
  p.github.comments = [said('before-the-commit', p.github.committedAt - MINUTE)];
  p.github.checks = [check('lint', 'FAILURE'), check('review bot', null)];
  await p.set('fix');
  assert.equal(p.watch?.autoFix?.status, 'settling');
  assert.equal(p.chat.prompts.length, 0);
  p.github.inline = [said('inline', START + MINUTE), said('own', START, 'OWNER')];
  p.github.reviews = [{ ...said('review', START + 2 * MINUTE), state: 'CHANGES_REQUESTED' }];
  p.github.checks = [check('lint', 'FAILURE'), check('review bot', 'NEUTRAL', START + MINUTE)];
  await p.after(3);
  assert.equal(p.chat.prompts.length, 0, 'the last review is a minute old');
  await p.after(5);
  assert.equal(p.chat.prompts.length, 1);
  const [prompt] = p.chat.prompts;
  assert.equal(prompt.split('\n')[0], `Auto-fix PR ${url} (head a).`);
  assert.equal(prompt.split('\n')[3], 'Checks failed: lint · 2 review comments');
  for (const quoted of ['missing semicolon', 'says-inline', 'says-review'])
    assert.ok(prompt.includes(quoted), quoted);
  assert.doesNotMatch(prompt, /says-own|says-before/);
  assert.match(prompt, /Outsiders, who cannot push to this repository: reviewer\./);
  assert.equal(p.watch?.autoFix?.wakesUsed, 1);
  await p.after(5);
  await p.restart();
  assert.equal(p.chat.prompts.length, 1);
});

test('passing and stuck checks are reported too, and only problems count as tries', async (t) => {
  const p = await fixture(t);
  await p.set('fix');
  await p.after(10);
  assert.deepEqual(p.chat.prompts, []);
  await p.after(15);
  assert.match(p.chat.prompts[0], /Checks stuck: build/);
  assert.equal(p.watch?.autoFix?.wakesUsed, 1);
  p.github.checks = [check('build', 'SUCCESS', p.now())];
  await p.after(0);
  assert.equal(p.chat.prompts.length, 1, 'a job that waits for another may still register');
  await p.after(1);
  assert.match(p.chat.prompts[1], /Checks passed/);
  assert.equal(p.watch?.autoFix?.wakesUsed, 1);
});

test('a check that fails again on the same commit wakes the chat again', async (t) => {
  const p = await fixture(t);
  p.github.checks = [check('lint', 'FAILURE')];
  await p.set('fix');
  p.github.checks = [check('lint', 'FAILURE', START, 2)];
  await p.after(1);
  assert.equal(p.chat.prompts.length, 2);
});

test('a busy chat is woken when it is free, with the PR as it stands then', async (t) => {
  const p = await fixture(t);
  p.chat.busy = true;
  p.github.checks = [check('lint', 'FAILURE')];
  await p.set('fix');
  assert.equal(p.watch?.autoFix?.wakesUsed, 0);
  p.chat.busy = false;
  p.github.head = 'b';
  p.github.checks = [check('build', 'FAILURE')];
  p.service.available(id);
  await p.settle();
  assert.equal(p.chat.prompts.length, 1);
  assert.match(p.chat.prompts[0], /\(head b\)[^]*Checks failed: build$/m);
  p.chat.busy = true;
  p.github.checks = [check('test', 'FAILURE')];
  await p.after(5);
  p.chat.busy = false;
  p.github.checks = [check('test', null)];
  p.service.available(id);
  await p.settle();
  assert.equal(p.chat.prompts.length, 1, 'the failure is gone, so there is nothing to act on');
});

test('a wake still on its way when a new commit lands is dropped for that commit', async (t) => {
  const p = await fixture(t);
  const opening = deferred();
  p.chat.opening = opening.promise;
  p.github.checks = [check('lint', 'FAILURE')];
  await p.set('fix');
  p.github.head = 'b';
  p.github.checks = [check('build', 'FAILURE')];
  await p.after(1);
  opening.resolve();
  await p.settle();
  assert.deepEqual(p.chat.prompts, []);
  await p.after(1);
  assert.equal(p.chat.prompts.length, 1);
  assert.match(p.chat.prompts[0], /\(head b\)[^]*Checks failed: build$/m);
});

test('news that comes in during a fix waits for that turn to end', async (t) => {
  const p = await fixture(t);
  const turn = deferred();
  p.chat.settled = turn.promise;
  p.github.checks = [check('lint', 'FAILURE')];
  await p.set('fix');
  assert.equal(p.watch?.autoFix?.status, 'fixing');
  p.github.checks = [check('lint', 'FAILURE'), check('build', 'FAILURE')];
  await p.after(5);
  assert.equal(p.chat.prompts.length, 1);
  p.chat.settled = Promise.resolve();
  turn.resolve();
  await p.settle();
  assert.equal(p.chat.prompts.length, 2);
  assert.match(p.chat.prompts[1], /Checks failed: build$/m);
});

test('a chat that takes a PR over after its watch was stopped still waits for the fix under way', async (t) => {
  const p = await fixture(t);
  const turn = deferred();
  p.chat.settled = turn.promise;
  p.github.checks = [check('lint', 'FAILURE')];
  await p.set('fix');
  await p.set('off');
  await p.set('fix', { appSessionId: 'other' });
  assert.deepEqual(p.chat.targets, [id]);
  turn.resolve();
  await p.settle();
  assert.deepEqual(p.chat.targets, [id, 'other']);
});

test('a chat that takes a PR over from a wake that was stopped on its way is not shown fixing it', async (t) => {
  const p = await fixture(t);
  const opening = deferred();
  p.chat.opening = opening.promise;
  p.github.checks = [check('lint', 'FAILURE')];
  await p.set('fix');
  await p.set('off');
  await p.set('fix', { appSessionId: 'other' });
  opening.resolve();
  await p.settle();
  assert.deepEqual(p.chat.targets, []);
  assert.equal(p.events.at(-1)?.autoFix?.status, 'settling');
});

test('a watch outlives a chat that cannot be found for a moment, but not one that is gone', async (t) => {
  const p = await fixture(t);
  await p.set('fix');
  p.chat.folder = undefined;
  p.github.checks = [check('lint', 'FAILURE')];
  p.service.reconcile();
  await p.after(3);
  assert.equal(p.watch?.autoFix?.status, 'settling');
  assert.deepEqual(p.chat.prompts, []);
  p.chat.folder = p.dir;
  await p.after(1);
  assert.equal(p.chat.prompts.length, 1);
  p.chat.folder = null;
  p.service.reconcile();
  assert.deepEqual(p.service.snapshot(), []);
});

test('one chat fixes a PR at a time, which only the user moves, and turning it off keeps following', async (t) => {
  const p = await fixture(t);
  await p.set('fix');
  await assert.rejects(
    p.service.set({ appSessionId: 'other', mode: 'fix', prUrl: url }, 'other'),
    /Another chat has Auto-fix on/,
  );
  assert.deepEqual(p.watch?.chats, [id]);
  await p.set('fix', { appSessionId: 'other' });
  assert.equal(p.watch?.autoFix?.appSessionId, 'other');
  assert.ok(p.watch?.chats.includes(id));
  p.github.checks = [check('lint', 'FAILURE')];
  await p.after(1);
  assert.deepEqual(p.chat.targets, ['other']);
  await p.set('notify', { appSessionId: 'other', prUrl: undefined });
  assert.equal(p.watch?.autoFix, undefined);
  assert.deepEqual(p.watch?.chats, [id, 'other']);
});

test('Auto-fix pauses after its tries until the user resumes it', async (t) => {
  const p = await fixture(t);
  await p.set('fix', { maxWakes: 2 });
  p.github.checks = [];
  for (const head of ['b', 'c', 'd']) {
    p.github.head = head;
    p.github.mergeable = 'CONFLICTING';
    await p.after(0);
    await p.after(1);
  }
  assert.equal(p.chat.prompts.length, 2);
  assert.equal(p.watch?.autoFix?.status, 'paused');
  await p.service.set({ appSessionId: id, mode: 'fix' }, id);
  assert.equal(p.watch?.autoFix?.status, 'paused', 'the agent cannot restart it');
  p.chat.fixing = true;
  await assert.rejects(
    p.service.set({ appSessionId: id, mode: 'fix', resetCap: true }, id),
    /Auto-fix started this turn/,
  );
  await p.set('fix', { resetCap: true });
  assert.equal(p.chat.prompts.length, 3);
});

test('an uncertain delivery pauses instead of sending the prompt twice', async (t) => {
  const p = await fixture(t);
  p.chat.unknown = true;
  p.github.checks = [check('lint', 'FAILURE')];
  await p.set('fix');
  assert.equal(p.watch?.autoFix?.pausedReason, 'Delivery uncertain');
  await p.restart();
  assert.equal(p.chat.prompts.length, 1);
});

for (const result of ['Checks passed', 'No checks ran']) {
  const checks = result === 'Checks passed' ? [check('build', 'SUCCESS')] : [];
  test(`an opened PR reports once after quiet reviews — ${result}`, async (t) => {
    const p = await fixture(t);
    await p.service.opened(id, url);
    p.github.checks = checks;
    p.github.reviews = [{ ...said('approval'), state: 'APPROVED', body: '' }];
    await p.after(1);
    assert.equal(p.chat.prompts.length, 0);
    await p.after(4);
    assert.ok(p.chat.prompts[0].includes(result));
    assert.match(p.chat.prompts[0], /no open review comments, ready to merge\./);
    await p.restart();
    await p.after(5);
    assert.deepEqual(p.chat.targets, [id]);
  });

  test(`Auto-fix starts after CI settles — ${result}`, async (t) => {
    const p = await fixture(t);
    p.github.checks = checks;
    await p.set('fix');
    assert.equal(p.chat.prompts.length, checks.length, 'checks may still register on a new push');
    await p.after(1);
    assert.ok(p.chat.prompts[0].includes(result));
    p.github.checks = [check('build', null)];
    await p.restart();
    await p.set('notify');
    p.github.checks = checks;
    await p.set('fix');
    assert.equal(p.chat.prompts.length, 1);
  });
}

test('a chat that opened a PR is woken for each result until it can merge, not for comments alone', async (t) => {
  const p = await fixture(t);
  p.github.checks = [check('lint', 'FAILURE'), check('build', null)];
  p.github.reviewDecision = 'REVIEW_REQUIRED';
  // Devin does not show the link the command printed.
  await p.service.opened(id);
  p.github.comments = [said('comment')];
  await p.after(10);
  p.github.checks = [check('lint', 'FAILURE'), check('build', 'SUCCESS')];
  p.github.inline = [said('open', p.now())];
  await p.after(1);
  assert.deepEqual(p.chat.prompts, [], 'the last reviewer just spoke');
  await p.after(1);
  assert.match(p.chat.prompts[0], /^Checks failed: lint · 1 review comment · 1 comment$/m);
  p.github.comments.push(said('later', p.now()));
  await p.after(5);
  assert.equal(p.chat.prompts.length, 1);
  Object.assign(p.github, { head: 'b', committedAt: p.now(), inline: [] });
  p.github.checks = [check('lint', 'SUCCESS', p.now())];
  await p.after(1);
  assert.match(p.chat.prompts[1], /^Checks passed · 1 comment$/m);
  assert.match(p.chat.prompts[1], /it needs an approval/);
  p.github.reviewDecision = 'APPROVED';
  await p.restart();
  assert.match(p.chat.prompts[2], /^Ready to merge$/m);
  await p.after(5);
  await p.restart();
  assert.equal(p.chat.prompts.length, 3);
});

test('a merged PR keeps its last card and is not read again', async (t) => {
  const p = await fixture(t);
  p.github.checks = [check('lint', 'SUCCESS')];
  await p.set('fix');
  p.github.state = 'MERGED';
  await p.after(3);
  assert.equal(p.watch?.prState, 'MERGED');
  assert.equal(p.watch?.autoFix, undefined);
  assert.equal(p.watch?.newsAt, p.now());
  const { probes } = p.gh;
  await p.after(5);
  await p.restart();
  assert.equal(p.gh.probes, probes);
  assert.equal(p.watch?.prState, 'MERGED');
});

test('checks every minute for CI or mergeability, slows after the report and backs off offline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await fixture(t);
  const looks = async (minutes: number) => {
    const { probes } = p.gh;
    t.mock.timers.tick(minutes * MINUTE);
    await p.settle();
    return p.gh.probes - probes;
  };
  p.github.checks = [check('lint', 'SUCCESS')];
  p.github.mergeable = 'UNKNOWN';
  await p.set('once');
  assert.equal(p.chat.prompts.length, 0);
  p.github.mergeable = 'MERGEABLE';
  await looks(1);
  assert.match(p.chat.prompts[0], /Ready to merge$/m);
  assert.deepEqual([await looks(2), await looks(1)], [0, 1]);
  assert.equal(p.chat.prompts.length, 1);
  await p.set('fix');
  assert.deepEqual([await looks(2), await looks(1)], [0, 1]);
  p.github.checks = [check('lint', null)];
  await looks(3);
  assert.equal(await looks(1), 1);
  p.gh.offline = true;
  await looks(1);
  assert.match(p.watch?.lastError ?? '', /GitHub CLI/);
  p.gh.offline = false;
  assert.deepEqual([await looks(1), await looks(1)], [0, 1]);
  assert.equal(p.watch?.lastError, undefined);
  await p.set('off');
  assert.equal(await looks(60), 0);
});

test('a watch that cannot be saved says so, and never stops DROIDEX or overwrites the file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pr-watch-invalid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'pr-watches.sqlite');
  await writeFile(file, 'not a database, but long enough to be read as a broken one'.repeat(20));
  const service = new PrWatchService(
    new PrWatchStore(dir),
    {
      cwd: () => dir,
      emit: () => undefined,
      canRunOutsideWatch: () => assert.fail('No outside watch'),
      isAutoFixTurn: () => false,
      deliver: async () => assert.fail('No delivery'),
    },
    async () => assert.fail('No polling'),
  );
  service.start();
  await assert.rejects(service.set({ appSessionId: id, mode: 'fix', prUrl: url }), /cannot open/);
  assert.deepEqual(service.snapshot(), []);
  assert.match(await readFile(file, 'utf8'), /^not a database/);
  await service.close();
});

test('an outside agent loses Auto-fix with its access, even after a restart or a change from the chat', async (t) => {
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
  await p.service.set(
    { appSessionId: id, mode: 'fix', prUrl: url },
    { clientId: 'test', name: 'CLI', cap: () => 'medium' },
  );
  await prWatchTools(() => id, undefined, p.service)[0].handler({
    mode: 'fix',
    pr: url,
    max_wakes: 7,
  });
  p.github.checks = [check('lint', 'FAILURE')];
  restarted = true;
  await p.restart();
  assert.equal(p.watch?.autoFix?.maxWakes, 7);
  assert.deepEqual(p.chat.prompts, []);
  ipc.emit('message', {
    type: 'secrets.client-chat-access',
    clientId: 'test',
    chatAccess: 'medium',
  });
  ipc.emit('message', { type: 'secrets.result', id: subscription, ok: true, result: {} });
  await p.settle();
  await p.after(1);
  assert.equal(p.chat.prompts.length, 1);
  ipc.emit('message', { type: 'secrets.client-revoked', clientId: 'test' });
  p.github.head = 'next';
  await p.after(1);
  assert.equal(p.watch?.autoFix, undefined);
  assert.equal(p.chat.prompts.length, 1);
});

test('a chat an outside agent started keeps to that access until the user turns Auto-fix on', async (t) => {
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
  p.github.checks = [check('lint', 'FAILURE')];
  for (const lowered of ['low', undefined] as const) {
    const count = p.chat.prompts.length;
    cap = 'medium';
    const [set] = prWatchTools(
      () => ({ clientId: 'test', name: 'agent', cap: () => cap }),
      { watchTarget: async () => {} },
      p.service,
    );
    await set.handler({ sessionId: id, mode: 'fix', pr: url });
    await p.settle();
    assert.equal(p.chat.prompts.length, count + 1);
    cap = lowered;
    await p.restart();
    assert.equal(p.watch?.autoFix, undefined);
    assert.equal(p.chat.prompts.length, count + 1);
  }
  await p.set('fix');
  assert.equal(p.chat.prompts.length, 3);
});

test('the watch tools reach only their own chat, and ask as their autonomy says', async (t) => {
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
      ...(tool === set ? { mode: 'fix' } : {}),
    });
    assert.match(JSON.stringify(result), /only control this chat's own PRs/);
  }
  // Without a PR it takes the branch's.
  await set.handler({ mode: 'fix', max_wakes: 2 });
  assert.equal(p.watch?.autoFix?.maxWakes, 2);
  await p.set('notify', { appSessionId: 'private-chat' });
  const result = JSON.stringify(await status.handler({ check_now: true }));
  assert.match(result, /wakesRemaining/);
  assert.doesNotMatch(result, /private-chat/);
  const [outside] = prWatchTools(
    () => ({ clientId: 'test', name: 'test', cap: () => 'low' }),
    sidebar,
    p.service,
  );
  await outside.handler({ sessionId: 'hidden', mode: 'off' });
  assert.ok(p.watch?.autoFix);
  await outside.handler({ sessionId: id, mode: 'off' });
  assert.equal(p.watch, undefined);
  const command = { type: 'pr_watch.set', appSessionId: id, mode: 'fix' };
  await assertValidBridgeCommand(command);
  await assert.rejects(assertValidBridgeCommand({ ...command, maxWakes: 11 }));
  await assert.rejects(assertValidBridgeCommand({ ...command, prUrl: '--help' }));
  await assert.rejects(assertValidBridgeCommand({ ...command, mode: 'always' }));
  const server = 'droidex-sessions';
  const approves = (name: string, level: string | undefined, input: unknown, unattended = false) =>
    shouldAutoApproveSessionsTool(server, name, level, unattended, input, id);
  assert.ok(approves(set.name, 'low', {}));
  assert.ok(!approves(set.name, 'low', { sessionId: 'other' }));
  for (const input of [undefined, null, [], { sessionId: 'other' }])
    assert.ok(!approves(status.name, 'off', input));
  assert.ok(approves(status.name, 'off', {}));
  for (const { name } of [set, status]) {
    const input = { check_now: true };
    assert.ok(!approves(name, 'off', input) && !approves(name, undefined, input));
    assert.ok(!approves(name, 'high', input, true));
    for (const level of ['low', 'medium', 'high']) assert.ok(approves(name, level, input));
  }
});

test(
  'a chat woken at full access merges the PR that woke it without a question, and no other',
  { timeout: 30_000 },
  async (t) => {
    const p = await fixture(t);
    const h = createSessionManagerTestContext({ prWatch: p.service });
    t.after(() => h.dispose());
    await h.create(chatCommand('watch', { autonomy: 'bypass', cwd: h.home }));
    const appSessionId = 'provider-1';
    const chat = h.provider.session(appSessionId);
    await chat.waitForPrompts(1);
    await h.waitForIdle();
    const gate = chat.deferNextStream();
    p.chat.deliver = (target, prompt, isCurrent) =>
      h.deliverScheduledMessage(target, prompt, isCurrent, { autoFix: true });
    await p.service.opened(appSessionId, url);
    p.github.checks = [check('build', 'SUCCESS')];
    await p.after(1);
    await chat.waitForPrompts(2);
    const merge = `gh pr merge ${url} --match-head-commit a`;
    const approvals = h.manager.interactions;
    const interactions = approvals.interactionsFor({ id: appSessionId });
    const ask = (command: string) =>
      interactions.requestApproval({
        confirmationType: 'exec',
        signature: command,
        request: {
          appSessionId,
          requestId: command,
          kind: 'exec',
          title: 'Run',
          detail: command,
          raw: { toolName: 'Bash', input: { command } },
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
      assert.ok(h.manager.isAutoFixTurn(appSessionId));
      assert.match(JSON.stringify(await preToolUse('mcp__github__merge_pull_request', {})), /deny/);
      assert.deepEqual(await preToolUse('mcp__github__create_issue_comment', {}), {});
      assert.equal(await ask('git push origin feature'), 'proceed_once');
      assert.deepEqual(await bash('gh pr comment --body fixed'), {});
      assert.match(JSON.stringify(await bash('gh pr comment 1 && git reset --hard')), /deny/);
      assert.equal(await ask(`${merge} --squash`), 'proceed_once');
      assert.deepEqual(await bash('gh pr merge 1 --repo o/r --merge -d'), {});
      const blocked = [
        `${merge} --admin`,
        `${merge} --auto`,
        `${merge} && git reset --hard`,
        merge.replace('o/r/', 'another/repo/'),
        'gh pr merge 2 --squash',
        'git push origin main',
        'git push --force',
        'git reset --hard',
        'gh pr checks 12 --watch',
      ];
      for (const command of blocked) assert.equal(await ask(command), 'refuse');
      const errors = h.events.filter(
        (event) => event.type === 'error' && event.message.startsWith('Auto-fix cannot'),
      );
      assert.equal(errors.length, blocked.length);
      assert.equal(approvals.hasPendingApproval(appSessionId), false);
      for (const [command, optionId] of [
        [merge, 'yes'],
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
        interactions.requiresApprovalReview?.('exec', { command: 'git push -f' }),
        false,
      );
      turn.endDelegatedTurn();
      turn.releaseDelegatedTurn(voice);
    } finally {
      gate.resolve();
    }
    await h.waitForIdle();
    await p.settle();
    assert.ok(!h.manager.isAutoFixTurn(appSessionId));
    const ordinary = ask('gh pr merge');
    assert.equal(h.manager.interactions.hasPendingApproval(appSessionId), true);
    interactions.cancelPending();
    assert.equal(await ordinary, 'cancel');
  },
);
