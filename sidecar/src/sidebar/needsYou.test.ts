import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type {
  ChatOrganization,
  NeedsYouItem,
  QuestionAnswer,
  SessionQuestion,
} from '@droidex/protocol';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import {
  createSessionManagerTestContext,
  errorEvents,
  historicalSummary,
  writeStartedDroidConversation,
} from '../testing/sessionManagerTestContext.js';
import { NeedsYou } from './needsYou.js';
import { NeedsYouStore, needsYouPath } from './needsYouStore.js';

/* A parent chat that started a child, the child's real request handling, and a
   Needs You whose store outlives each run of the sidecar. */
function harness() {
  const path = join(mkdtempSync(join(tmpdir(), 'needs-you-')), 'needs-you.sqlite');
  let needsYou: NeedsYou;
  const h = createInteractionsHarness({
    requestOpened: (id, requestId, ask) => needsYou.asked(id, requestId, ask),
    requestClosed: (id, requestId) => needsYou.settled(id, requestId),
    requestAnswered: (id, requestId) => needsYou.answeredInChat(id, requestId),
  });
  h.addLiveSession('parent');
  h.addLiveSession('child').summary.startedBy = {
    by: 'chat',
    appSessionId: 'parent',
    reportBack: true,
  };
  const published: NeedsYouItem[][] = [];
  const delivered: string[] = [];
  const organization = new Map<string, ChatOrganization>();
  const host: ConstructorParameters<typeof NeedsYou>[0] = {
    summary: (id) => h.liveSessions.get(id)?.summary,
    isProjectSession: () => false,
    organization: (id) => organization.get(id),
    deliver: (id, prompt, isCurrent) => {
      if (!isCurrent()) return Promise.resolve({ status: 'cancelled' });
      delivered.push(`${id}: ${prompt}`);
      return Promise.resolve({ status: 'accepted', settled: Promise.resolve() });
    },
    respondToApproval: (appSessionId, requestId, decision) =>
      h.interactions.respondToApproval(
        appSessionId,
        requestId,
        decision === 'approve' ? 'proceed_once' : 'refuse',
        true,
      ),
    respondToQuestion: (appSessionId, requestId, answers) => {
      h.interactions.respondToQuestion(appSessionId, requestId, false, answers, true);
    },
    needsYouChanged: (items) => {
      published.push(items);
    },
  };
  needsYou = new NeedsYou(host, path);
  return {
    h,
    host,
    path,
    child: h.interactions.interactionsFor({ id: 'child' }),
    published,
    delivered,
    organization,
    get needsYou() {
      return needsYou;
    },
    // The old run's requests end with it, after its Needs You has stopped listening.
    async restart() {
      await needsYou.close();
      h.interactions.forgetSession('child');
      needsYou = new NeedsYou(host, path);
    },
  };
}

function approval(requestId: string) {
  return {
    request: {
      appSessionId: 'child',
      requestId,
      kind: 'exec' as const,
      title: 'Run a command',
      detail: 'npm test',
      diff: '@@ -1 +1 @@\n-a\n+b',
      canAlwaysAllow: false,
      raw: null,
    },
    confirmationType: 'exec',
  };
}

test('an approval asked with no window open is approved from Needs You, before and after a restart', async () => {
  const s = harness();
  const first = s.child.requestApproval(approval('first'));
  // What a window receives when it opens.
  const [item, ...rest] = s.needsYou.items();
  assert.ok(item);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    { parent: item.parentAppSessionId, source: item.sourceAppSessionId, live: item.live },
    { parent: 'parent', source: 'child', live: true },
  );
  assert.deepEqual(item.ask, {
    kind: 'approval',
    title: 'Run a command',
    detail: 'npm test',
    diff: '@@ -1 +1 @@\n-a\n+b',
  });
  await s.needsYou.settle(item.id, { decision: 'approve' });
  assert.equal(await first, 'proceed_once');
  assert.deepEqual(s.published.at(-1), []);

  void s.child.requestApproval(approval('second'));
  await s.restart();
  const [earlier] = s.needsYou.items();
  assert.ok(earlier && !earlier.live);
  await s.needsYou.settle(earlier.id, { decision: 'approve' });
  assert.deepEqual(s.delivered, [
    'child: You asked this before DROIDEX restarted:\nRun a command\nnpm test\n\n```diff\n@@ -1 +1 @@\n-a\n+b\n```\n\nI approve. Go ahead.',
  ]);
  assert.deepEqual(s.needsYou.items(), []);
  assert.deepEqual(s.published.at(-1), []);
  await s.needsYou.close();
});

test('answering in the child, or the child ending, clears its item', async () => {
  const s = harness();
  const questions: SessionQuestion['questions'] = [
    { index: 0, question: 'Which API version?', options: [{ label: 'v2' }, { label: 'v3' }] },
  ];
  const asked = s.child.requestQuestion(questions);
  const event = s.h.emitted.at(-1);
  assert.ok(event?.type === 'question.requested');
  assert.deepEqual(
    s.needsYou.items().map((item) => item.ask),
    [{ kind: 'question', questions }],
  );
  const answers: QuestionAnswer[] = [
    { index: 0, question: 'Which API version?', selected: ['v3'] },
  ];
  await s.h.interactions.handle({
    type: 'question.respond',
    appSessionId: 'child',
    requestId: event.question.requestId,
    cancelled: false,
    answers,
  });
  assert.deepEqual(await asked, { cancelled: false, answers });
  assert.deepEqual(s.needsYou.items(), []);
  assert.deepEqual(s.published.at(-1), []);

  void s.child.requestQuestion(questions);
  assert.equal(s.needsYou.items().length, 1);
  s.h.interactions.forgetSession('child');
  assert.deepEqual(s.needsYou.items(), []);
  assert.deepEqual(s.published.at(-1), []);
  await s.needsYou.close();
});

test('an answer to an item from before a restart reaches the chat through the manager', async () => {
  const h = createSessionManagerTestContext();
  try {
    const startedBy = { by: 'chat', appSessionId: 'parent', reportBack: true } as const;
    h.fixture.seedHistorySummaries([
      historicalSummary('parent', 'parent'),
      { ...historicalSummary('child', 'child'), startedBy },
    ]);
    writeStartedDroidConversation(h.home, 'child');
    const store = new NeedsYouStore(needsYouPath());
    const itemId = store.put({
      parent: 'parent',
      source: 'child',
      requestId: 'before-restart',
      ask: { kind: 'approval', title: 'Run a command', detail: 'npm test' },
      createdAt: Date.now(),
    });
    store.close();
    await h.whenSessionHistoryReady();

    await h.handle({ type: 'needsYou.settle', requestId: 'settle-1', itemId, decision: 'approve' });
    await h.provider.waitForPrompts('child', 1);
    assert.match(h.provider.session('child').prompts[0] ?? '', /I approve\. Go ahead\.$/);
    assert.deepEqual(errorEvents(h.events), []);
    const lists = h.events.flatMap((event) =>
      event.type === 'needsYou.items' ? [event.items] : [],
    );
    assert.deepEqual(lists.at(-1), []);
  } finally {
    await h.dispose();
  }
});

test('nothing is listed for an empty question or an archived chat, and an answer SQLite cannot record or the chat does not take is refused', async (t) => {
  const s = harness();
  void s.child.requestQuestion([]);
  s.organization.set('parent', { archivedAt: 1 });
  void s.child.requestApproval(approval('after-archive'));
  assert.deepEqual(s.needsYou.items(), []);
  s.organization.clear();

  const asked = s.child.requestApproval(approval('locked'));
  const [item] = s.needsYou.items();
  assert.ok(item);
  const remove = t.mock.method(NeedsYouStore.prototype, 'remove', () => {
    throw new Error('database is locked');
  });
  // Refused through a restart too, so the next run cannot offer the opposite answer.
  await assert.rejects(s.needsYou.settle(item.id, { decision: 'deny' }), /could not record/);
  assert.equal(s.h.interactions.pendingApproval('child', 'locked')?.kind, 'exec');
  assert.deepEqual(
    s.needsYou.items().map(({ id }) => id),
    [item.id],
  );
  remove.mock.restore();
  await s.needsYou.settle(item.id, { decision: 'deny' });
  assert.equal(await asked, 'refuse');

  // Like a plan that cannot leave Spec, an approval its chat declines is not taken in silence.
  const declined = s.child.requestApproval(approval('declined'));
  const [last] = s.needsYou.items();
  const child = s.h.liveSessions.get('child');
  assert.ok(last && child);
  child.closePromise = Promise.resolve();
  await assert.rejects(
    s.needsYou.settle(last.id, { decision: 'approve' }),
    /did not take your answer/,
  );
  // No list drops the item first, which a window would read as taken.
  assert.deepEqual(
    s.published.at(-1)?.map(({ id }) => id),
    [last.id],
  );
  assert.equal(await declined, 'cancel');
  await s.restart();
  assert.deepEqual(s.needsYou.items(), []);
  await s.needsYou.close();
});

test('an answer in the child that SQLite cannot record puts its card back with the reason', async (t) => {
  const s = harness();
  const approved = s.child.requestApproval(approval('locked'));
  const questions: SessionQuestion['questions'] = [
    { index: 0, question: 'Which API version?', options: [{ label: 'v2' }, { label: 'v3' }] },
  ];
  void s.child.requestQuestion(questions);
  const asked = s.h.emitted.at(-1);
  assert.ok(asked?.type === 'question.requested');
  const items = s.needsYou.items().map(({ id }) => id);
  const remove = t.mock.method(NeedsYouStore.prototype, 'remove', () => {
    throw new Error('database is locked');
  });
  s.h.emitted.length = 0;

  await s.h.interactions.handle({
    type: 'approval.respond',
    appSessionId: 'child',
    requestId: 'locked',
    outcome: 'refuse',
  });
  await s.h.interactions.handle({
    type: 'question.respond',
    appSessionId: 'child',
    requestId: asked.question.requestId,
    cancelled: true,
    answers: [],
  });
  assert.deepEqual(
    s.h.emitted.map((event) => event.type),
    ['approval.requested', 'question.requested'],
  );
  // A toast with the reason; the chat itself has not failed.
  assert.deepEqual(
    s.h.errors.map(({ appSessionId, code, recoverable }) => [appSessionId, code, recoverable]),
    [
      ['child', 'interaction.answer_unrecorded', true],
      ['child', 'interaction.answer_unrecorded', true],
    ],
  );
  assert.match(s.h.errors[0]?.message ?? '', /could not record/);
  assert.equal(s.h.interactions.isQuestionPending('child', asked.question.requestId), true);
  assert.deepEqual(
    s.needsYou.items().map(({ id }) => id),
    items,
  );

  remove.mock.restore();
  await s.h.interactions.handle({
    type: 'approval.respond',
    appSessionId: 'child',
    requestId: 'locked',
    outcome: 'refuse',
  });
  assert.equal(await approved, 'refuse');
  await s.needsYou.close();
});

test('a question reply naming an approval leaves the approval and its item waiting', async () => {
  const s = harness();
  void s.child.requestApproval(approval('approval'));
  const [item] = s.needsYou.items();
  assert.ok(item);
  await s.h.interactions.handle({
    type: 'question.respond',
    appSessionId: 'child',
    requestId: 'approval',
    cancelled: true,
    answers: [],
  });
  assert.equal(s.h.interactions.pendingApproval('child', 'approval')?.kind, 'exec');
  assert.deepEqual(
    s.needsYou.items().map(({ id }) => id),
    [item.id],
  );
  await s.needsYou.close();
});

test('a refused answer SQLite will not take back stays listed and is kept once it can be, until Deny clears it', async (t) => {
  const s = harness();
  void s.child.requestApproval(approval('before'));
  await s.restart();
  const [item] = s.needsYou.items();
  assert.ok(item);
  t.mock.method(s.host, 'deliver', () =>
    Promise.resolve({ status: 'unavailable', error: 'not running' }),
  );
  const put = t.mock.method(NeedsYouStore.prototype, 'put', () => {
    throw new Error('database is locked');
  });
  await assert.rejects(s.needsYou.settle(item.id, { decision: 'approve' }), /could not be reached/);
  assert.deepEqual(
    s.published.at(-1)?.map(({ id }) => id),
    [item.id],
  );
  put.mock.restore();
  await s.restart();
  assert.deepEqual(
    s.needsYou.items().map(({ id }) => id),
    [item.id],
  );
  // The chat no longer waits on it, so Deny sends nothing and a chat that cannot open never pins it.
  await s.needsYou.settle(item.id, { decision: 'deny' });
  assert.deepEqual(s.needsYou.items(), []);
  await s.needsYou.close();
});

test('a child asking anew drops what it asked before a restart, even when the new ask cannot be kept', async () => {
  const s = harness();
  void s.child.requestApproval(approval('before'));
  await s.restart();
  assert.equal(s.needsYou.items().length, 1);
  void s.child.requestQuestion([{ index: -1, question: 'Which?', options: [] }]);
  assert.deepEqual(s.published.at(-1), []);
  await s.needsYou.close();
});

test('one failed delete still clears every item a user message made moot', async (t) => {
  const s = harness();
  void s.child.requestApproval(approval('one'));
  void s.child.requestApproval(approval('two'));
  await s.restart();
  assert.equal(s.needsYou.items().length, 2);
  const [first] = s.needsYou.items();
  assert.ok(first);
  const remove = t.mock.method(NeedsYouStore.prototype, 'remove', () => {
    throw new Error('database is locked');
  });
  s.needsYou.userMessage('child');
  assert.deepEqual(s.published.at(-1), []);
  remove.mock.restore();
  await assert.rejects(s.needsYou.settle(first.id, { decision: 'approve' }), /already answered/);
  assert.deepEqual(s.delivered, []);
  await s.needsYou.close();
});

test('a question the store would not read back is not stored, and an unreadable row still holds its chat', async () => {
  const s = harness();
  void s.child.requestApproval(approval('kept'));
  void s.child.requestQuestion([{ index: -1, question: 'Which?', options: [] }]);
  assert.deepEqual(
    s.needsYou.items().map((item) => item.ask.kind),
    ['approval'],
  );
  await s.needsYou.close();

  const db = new DatabaseSync(s.path);
  db.prepare('UPDATE needs_you SET ask = ?').run('{"kind":"question","questions":[{"index":-1}]}');
  db.close();
  const reopened = new NeedsYou(s.host, s.path);
  assert.deepEqual(
    reopened.items().map((item) => item.ask),
    [{ kind: 'question', questions: [] }],
  );
  assert.ok(reopened.waitsOnUser('child'));
  assert.ok(!reopened.waitsOnUser('parent'));
  await reopened.close();
});
