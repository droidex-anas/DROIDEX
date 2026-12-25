import assert from 'node:assert/strict';
import test from 'node:test';

import type * as Protocol from '@droidex/protocol';
import { droidexUserDataDir } from './droidexPaths.js';
import { LiveRuntimeJournal, liveRuntimeJournalPath } from './liveRuntimeJournal.js';
import type { ProcessRecord } from './processes/processTree.js';
import { SessionLineageStore, sessionLineagePath } from './sessionLineage.js';
import { SessionRuntimeWarmUp } from './sessionRuntimeWarmUp.js';
import { fastForward } from './testing/fastForward.js';
import { writeProviderConversation } from './testing/historyCharacterizationSupport.js';
import {
  chatCommand,
  createSessionManagerTestContext,
  pauseRetirementClose,
  providerCloses,
  writeStartedDroidConversation,
} from './testing/sessionManagerTestContext.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

test('a warm-up queued behind another is skipped once its chat is no longer selected', async () => {
  // Chat A is still resuming when the user settles on B, so B waits behind A.
  // Moving on to C before A finishes must drop B: only what is on screen when
  // its turn comes is worth a process.
  const resumed: string[] = [];
  let finishA = (): void => undefined;
  const warmUp = new SessionRuntimeWarmUp({
    ready: () => Promise.resolve(),
    isResumable: () => true,
    isLive: () => false,
    resume: (id) => {
      resumed.push(id);
      return id === 'A' ? new Promise<void>((resolve) => (finishA = resolve)) : Promise.resolve();
    },
  });

  warmUp.selected('A');
  const a = warmUp.flush();
  // Let A's resume actually begin before the selection moves on.
  await new Promise((resolve) => setImmediate(resolve));
  warmUp.selected('B');
  const b = warmUp.flush();
  warmUp.selected('C');
  finishA();
  await Promise.all([a, b]);
  assert.deepEqual(resumed, ['A'], 'B was left before its turn came, so it never resumes');

  await warmUp.flush();
  assert.deepEqual(resumed, ['A', 'C'], 'the chat that is on screen still warms');
});

test('warm-up owns readiness and resume failures once and permits a later attempt', async (t) => {
  const errors: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => errors.push(args));
  let attempts = 0;
  let readyFails = true;
  const warmUp = new SessionRuntimeWarmUp({
    ready: async () => {
      if (readyFails) throw new Error('readiness failed');
    },
    isResumable: () => true,
    isLive: () => false,
    resume: async () => {
      if (++attempts === 1) throw new Error('resume failed');
    },
  });
  t.after(() => warmUp.stop());
  warmUp.selected('A');
  await warmUp.flush();
  readyFails = false;
  warmUp.selected('A');
  await warmUp.flush();
  warmUp.selected('A');
  await warmUp.flush();
  assert.equal(attempts, 2);
  assert.deepEqual(errors, [
    ['Could not warm session runtime: readiness failed'],
    ['Could not warm session runtime: resume failed'],
  ]);
});

test('selection abandoned while readiness is pending never begins resuming', async (t) => {
  const resumed: string[] = [];
  let reconcile = (): void => undefined;
  const ready = new Promise<void>((resolve) => {
    reconcile = resolve;
  });
  let waiting = (): void => undefined;
  const started = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  const warmUp = new SessionRuntimeWarmUp({
    ready: () => {
      waiting();
      return ready;
    },
    isResumable: () => true,
    isLive: () => false,
    resume: async (id) => {
      resumed.push(id);
    },
  });
  t.after(() => warmUp.stop());
  warmUp.selected('A');
  const first = warmUp.flush();
  await started;
  warmUp.selected('B');
  const second = warmUp.flush();
  reconcile();
  await Promise.all([first, second]);
  assert.deepEqual(resumed, ['B']);
});

test('selecting a discovered Droid chat never opens it, even after sending to it', async () => {
  const h = createSessionManagerTestContext({ sessionRuntimeIdleMs: 0 });
  const appSessionId = 'discovered-droid';
  try {
    writeProviderConversation(h.home, appSessionId, 'External conversation');
    await h.handle({ type: 'sessions.list' });
    assert.equal(
      h.events.some(
        (event) =>
          event.type === 'sessions.list' &&
          event.sessions.some((session) => session.appSessionId === appSessionId),
      ),
      false,
      'unowned external Droid chats are not listed',
    );
    const focus = {
      focusedAppSessionId: appSessionId,
      visibleAppSessionIds: [appSessionId],
    };

    await h.handle({ type: 'app.backgroundWork', tier: 'interactive', ...focus });
    await h.warmSelectedSessionRuntime();
    assert.equal(h.runtime.loadCalls.length, 0, 'selection must not load a foreign chat');
    assert.equal(h.manager.canOpenInBackground(appSessionId), false);

    // Past warm-ups, upgrade claims, and closed-chat settings edits can write this row without creation.
    h.fixture.seedHistorySummaries([
      sessionSummary({ appSessionId, providerSessionId: appSessionId }),
    ]);
    await h.handle({ type: 'sessions.list' });
    assert.ok(
      h.events.some(
        (event) =>
          event.type === 'sessions.list' &&
          event.sessions.some((session) => session.appSessionId === appSessionId),
      ),
    );
    await h.handle({ type: 'session.loadHistory', appSessionId });
    assert.ok(
      h.events.some(
        (event) =>
          event.type === 'session.history' &&
          event.appSessionId === appSessionId &&
          event.transcripts.length > 0,
      ),
    );
    await h.handle({ type: 'app.backgroundWork', tier: 'hidden', ...focus });
    await h.handle({ type: 'app.backgroundWork', tier: 'interactive', ...focus });
    await h.warmSelectedSessionRuntime();
    assert.equal(h.runtime.loadCalls.length, 0, 'a saved summary does not prove creation');

    await h.handle({ type: 'session.send', appSessionId, text: 'Continue this conversation' });
    assert.deepEqual(
      h.runtime.loadCalls.map((call) => call.sessionId),
      [appSessionId],
    );
    assert.deepEqual(h.provider.session(appSessionId).prompts, ['Continue this conversation']);
    assert.equal(h.manager.canOpenInBackground(appSessionId), true);

    await h.handle({ type: 'app.backgroundWork', tier: 'hidden', ...focus });
    await h.retireIdleSessionRuntimes();
    assert.deepEqual(providerCloses(h), [appSessionId]);
    assert.equal(h.manager.canOpenInBackground(appSessionId), false);
    await h.handle({ type: 'app.backgroundWork', tier: 'interactive', ...focus });
    await h.warmSelectedSessionRuntime();
    assert.deepEqual(
      h.runtime.loadCalls.map((call) => call.sessionId),
      [appSessionId],
      'sending to a discovered chat does not make it eligible for warm-up',
    );
  } finally {
    await h.dispose();
  }
});

test('Droid chats DROIDEX created, forked, or compacted still warm on selection', async () => {
  const h = createSessionManagerTestContext();
  try {
    writeStartedDroidConversation(h.home, 'created-droid');
    writeProviderConversation(h.home, 'forked-droid', 'Local fork');
    writeStartedDroidConversation(h.home, 'before-compaction');
    writeProviderConversation(h.home, 'compacted-droid', 'After compaction');
    new SessionLineageStore(sessionLineagePath(droidexUserDataDir())).record('forked-droid', {
      kind: 'fork',
      sourceAppSessionId: 'created-droid',
      forkedAt: Date.now(),
    });
    h.fixture.seedHistorySummaries([
      sessionSummary({ appSessionId: 'created-droid' }),
      sessionSummary({ appSessionId: 'forked-droid' }),
      sessionSummary({
        appSessionId: 'before-compaction',
        providerSessionId: 'compacted-droid',
        compactedFromProviderSessionIds: ['before-compaction'],
      }),
    ]);
    for (const appSessionId of ['created-droid', 'forked-droid', 'before-compaction']) {
      await h.handle({
        type: 'app.backgroundWork',
        tier: 'interactive',
        focusedAppSessionId: appSessionId,
        visibleAppSessionIds: [appSessionId],
      });
      await h.warmSelectedSessionRuntime();
    }
    const opened = h.runtime.loadCalls.map((call) => call.sessionId);
    assert.deepEqual(opened, ['created-droid', 'forked-droid', 'compacted-droid']);
    for (const id of opened) assert.deepEqual(h.provider.session(id).prompts, []);
  } finally {
    await h.dispose();
  }
});

test('startup leaves a discovered Droid chat in history and recovers a chat DROIDEX created', async () => {
  const h = createSessionManagerTestContext();
  const discovered = 'discovered-droid';
  const created = 'created-droid';
  try {
    writeProviderConversation(h.home, discovered, 'External conversation');
    writeStartedDroidConversation(h.home, created);
    h.fixture.seedHistorySummaries([
      sessionSummary({ appSessionId: discovered }),
      sessionSummary({ appSessionId: created }),
    ]);
    const journal = new LiveRuntimeJournal(liveRuntimeJournalPath(droidexUserDataDir()));
    const now = Date.now();
    journal.write({
      sessions: [discovered, created].map((id, index) => ({
        appSessionId: id,
        providerSessionId: id,
        phase: 'paused',
        streaming: false,
        lastActiveAt: now - index,
      })),
      children: [],
      processes: [],
    });

    await h.whenSessionHistoryReady();
    assert.deepEqual(
      h.runtime.loadCalls.map((call) => call.sessionId),
      [created],
    );
    assert.deepEqual(
      journal.read().sessions.map((session) => session.appSessionId),
      [created],
    );

    await h.handle({ type: 'session.loadHistory', appSessionId: discovered });
    assert.ok(
      h.events.some(
        (event) =>
          event.type === 'session.history' &&
          event.appSessionId === discovered &&
          event.transcripts.length > 0,
      ),
    );
  } finally {
    await h.dispose();
  }
});

test('hiding the window pauses warm-up, retires idle visible runtimes, and unhiding quietly re-warms focus', async () => {
  const h = createSessionManagerTestContext({ sessionRuntimeIdleMs: 0 });
  try {
    await h.create(chatCommand('focused', { goal: 'first' }));
    await h.waitForIdle();
    await h.create(chatCommand('beside', { goal: 'second' }));
    await h.waitForIdle();
    const created = h.events.filter(
      (event): event is Extract<Protocol.ServerEvent, { type: 'session.created' }> =>
        event.type === 'session.created',
    );
    const [focused, beside] = created.map((event) => event.session.appSessionId);
    assert.ok(focused && beside);
    writeStartedDroidConversation(h.home, focused);
    writeStartedDroidConversation(h.home, beside);

    await h.handle({
      type: 'app.backgroundWork',
      tier: 'interactive',
      focusedAppSessionId: focused,
      visibleAppSessionIds: [focused, beside],
    });
    await h.retireIdleSessionRuntimes();
    assert.deepEqual(providerCloses(h), []);

    await h.handle({
      type: 'app.backgroundWork',
      tier: 'hidden',
      focusedAppSessionId: focused,
      visibleAppSessionIds: [focused, beside],
    });
    await h.retireIdleSessionRuntimes();
    assert.deepEqual(providerCloses(h).sort(), [beside, focused].sort());

    await h.handle({
      type: 'app.backgroundWork',
      tier: 'hidden',
      focusedAppSessionId: beside,
      visibleAppSessionIds: [focused, beside],
    });
    await h.warmSelectedSessionRuntime();
    assert.equal(h.runtime.loadCalls.length, 0);

    await h.handle({
      type: 'app.backgroundWork',
      tier: 'interactive',
      focusedAppSessionId: beside,
      visibleAppSessionIds: [focused, beside],
    });
    const rows = () => h.events.filter((event) => event.type === 'event.appended').length;
    const rowsBeforeWarm = rows();
    await h.warmSelectedSessionRuntime();
    assert.deepEqual(
      h.runtime.loadCalls.map((call) => call.sessionId),
      [beside],
    );
    assert.equal(rows(), rowsBeforeWarm, 'a warm-up must not write a row into the transcript');
  } finally {
    await h.dispose();
  }
});

test('refocusing a session while retirement is still closing waits for close and re-warms it', async () => {
  const h = createSessionManagerTestContext({ sessionRuntimeIdleMs: 0 });
  try {
    await h.create(chatCommand('focused', { goal: 'first' }));
    await h.waitForIdle();
    const created = h.events.find(
      (event): event is Extract<Protocol.ServerEvent, { type: 'session.created' }> =>
        event.type === 'session.created',
    );
    const focused = created?.session.appSessionId;
    assert.ok(focused);
    writeStartedDroidConversation(h.home, focused);

    await h.handle({
      type: 'app.backgroundWork',
      tier: 'hidden',
      focusedAppSessionId: focused,
      visibleAppSessionIds: [focused],
    });
    const retirement = await pauseRetirementClose(h, focused);

    // User un-hides the window while retirement's provider close is still pending.
    await h.handle({
      type: 'app.backgroundWork',
      tier: 'interactive',
      focusedAppSessionId: focused,
      visibleAppSessionIds: [focused],
    });
    const warming = h.warmSelectedSessionRuntime();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.runtime.loadCalls.length, 0, 'warm-up waits for the in-flight close to finish');

    await Promise.all([retirement.finish(), warming]);
    assert.deepEqual(
      h.runtime.loadCalls.map((call) => call.sessionId),
      [focused],
      'warm-up reopens the focused session once retirement finishes closing it',
    );
  } finally {
    await h.dispose();
  }
});

test('opening a browser while retirement is still closing waits so retirement cannot destroy it', async () => {
  const h = createSessionManagerTestContext({ sessionRuntimeIdleMs: 0 });
  try {
    await h.create(chatCommand('focused', { goal: 'first' }));
    await h.waitForIdle();
    const created = h.events.find(
      (event): event is Extract<Protocol.ServerEvent, { type: 'session.created' }> =>
        event.type === 'session.created',
    );
    const focused = created?.session.appSessionId;
    assert.ok(focused);

    await h.handle({
      type: 'app.backgroundWork',
      tier: 'hidden',
      focusedAppSessionId: focused,
      visibleAppSessionIds: [focused],
    });
    const retirement = await pauseRetirementClose(h, focused);

    const opening = h.handle({
      type: 'browser.open',
      appSessionId: focused,
      url: 'https://example.test',
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      h.browsers.hasSession(focused),
      false,
      'browser.open waits behind the pending close',
    );

    await Promise.all([retirement.finish(), opening]);
    assert.equal(h.browsers.hasSession(focused), true, 'new browser survives retirement close');
    const browserEvents = h.events
      .filter((event) => event.type === 'browser.updated' || event.type === 'browser.closed')
      .map((event) => event.type);
    assert.equal(browserEvents.at(-1), 'browser.updated');
  } finally {
    await h.dispose();
  }
});

test('switching selection away from a session with a stuck close warms the new selection immediately', async (t) => {
  const resumed: string[] = [];
  let waitingOnA = (): void => undefined;
  const enteredCloseWait = new Promise<void>((resolve) => {
    waitingOnA = resolve;
  });
  const neverSettlingClose = new Promise<void>(() => undefined);
  const warmUp = new SessionRuntimeWarmUp({
    ready: () => Promise.resolve(),
    waitForPendingClose: (id) => {
      if (id !== 'A') return undefined;
      waitingOnA();
      return neverSettlingClose;
    },
    isResumable: () => true,
    isLive: () => false,
    resume: async (id) => {
      resumed.push(id);
    },
  });
  t.after(() => warmUp.stop());

  warmUp.selected('A');
  const first = warmUp.flush();
  await enteredCloseWait;

  warmUp.selected('B');
  const second = warmUp.flush();
  await Promise.all([first, second]);
  assert.deepEqual(resumed, ['B']);
});

test('closing a browser while retirement is closing cancels the deferred browser open', async () => {
  const h = createSessionManagerTestContext({ sessionRuntimeIdleMs: 0 });
  try {
    await h.create(chatCommand('focused', { goal: 'first' }));
    await h.waitForIdle();
    const created = h.events.find(
      (event): event is Extract<Protocol.ServerEvent, { type: 'session.created' }> =>
        event.type === 'session.created',
    );
    const focused = created?.session.appSessionId;
    assert.ok(focused);

    await h.handle({
      type: 'app.backgroundWork',
      tier: 'hidden',
      focusedAppSessionId: focused,
      visibleAppSessionIds: [focused],
    });
    const retirement = await pauseRetirementClose(h, focused);

    const opening = h.handle({
      type: 'browser.open',
      appSessionId: focused,
      url: 'https://example.test',
    });
    await new Promise((resolve) => setImmediate(resolve));
    await h.handle({ type: 'browser.close', appSessionId: focused });

    await Promise.all([retirement.finish(), opening]);
    assert.equal(h.browsers.hasSession(focused), false, 'cancelled open does not reopen browser');
    const browserEvents = h.events
      .filter((event) => event.type === 'browser.updated' || event.type === 'browser.closed')
      .map((event) => event.type);
    assert.equal(browserEvents.includes('browser.updated'), false);
    assert.equal(browserEvents.at(-1), 'browser.closed');
  } finally {
    await h.dispose();
  }
});

test('pending close fence stays active after unregister until close cleanup finishes', async () => {
  let focused: string | undefined;
  let openingDuringPostUnregister: Promise<void> | undefined;
  let browserOpenedImmediatelyAfterUnregister: boolean | undefined;
  const h = createSessionManagerTestContext({
    sessionRuntimeIdleMs: 0,
    onEvent: (event) => {
      if (
        openingDuringPostUnregister ||
        event.type !== 'session.closed' ||
        event.appSessionId !== focused
      )
        return;
      // session.closed fires after registry.unregister() and before close cleanup finishes.
      openingDuringPostUnregister = h.handle({
        type: 'browser.open',
        appSessionId: focused,
        url: 'https://example.test',
      });
      browserOpenedImmediatelyAfterUnregister = h.browsers.hasSession(focused);
    },
  });
  try {
    await h.create(chatCommand('focused', { goal: 'first' }));
    await h.waitForIdle();
    const created = h.events.find(
      (event): event is Extract<Protocol.ServerEvent, { type: 'session.created' }> =>
        event.type === 'session.created',
    );
    focused = created?.session.appSessionId;
    assert.ok(focused);

    await h.handle({
      type: 'app.backgroundWork',
      tier: 'hidden',
      focusedAppSessionId: focused,
      visibleAppSessionIds: [focused],
    });
    await h.retireIdleSessionRuntimes();
    assert.ok(openingDuringPostUnregister, 'session.closed callback triggered browser.open');
    assert.equal(
      browserOpenedImmediatelyAfterUnregister,
      false,
      'browser.open still waited for close cleanup after unregister',
    );
    await openingDuringPostUnregister;
    assert.equal(
      h.browsers.hasSession(focused),
      true,
      'browser.open proceeded once close cleanup settled',
    );
  } finally {
    await h.dispose();
  }
});

test('a post-unregister close failure still allows a queued resume to reopen the chat', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  let focused: string | undefined;
  let reopening: Promise<void> | undefined;
  const h = createSessionManagerTestContext({
    sessionRuntimeIdleMs: 0,
    onEvent: (event) => {
      if (reopening || event.type !== 'session.closed' || event.appSessionId !== focused) return;
      reopening = h.handle({ type: 'session.resume', appSessionId: focused });
    },
  });
  try {
    await h.create(chatCommand('focused', { goal: 'first' }));
    await h.waitForIdle();
    const created = h.events.find(
      (event): event is Extract<Protocol.ServerEvent, { type: 'session.created' }> =>
        event.type === 'session.created',
    );
    focused = created?.session.appSessionId;
    assert.ok(focused);
    writeProviderConversation(h.home, focused, 'focused');
    h.provider.session(focused).nextCloseError = new Error('provider close failed');

    await h.handle({
      type: 'app.backgroundWork',
      tier: 'hidden',
      focusedAppSessionId: focused,
      visibleAppSessionIds: [focused],
    });
    await h.retireIdleSessionRuntimes();
    assert.ok(reopening, 'session.closed callback triggered session.resume');
    await reopening;
    assert.deepEqual(
      h.runtime.loadCalls.map((call) => call.sessionId),
      [focused],
      'resume reopened the chat after the failed close finished unregistering',
    );
  } finally {
    await h.dispose();
  }
});

test('idle retirement aborts before SIGTERM when the kill snapshot discovers a new child, while explicit close still kills it', async (t) => {
  const root: ProcessRecord = { pid: 600, ppid: 1, startedAt: 0, command: '/usr/local/bin/droid' };
  const child: ProcessRecord = {
    pid: 700,
    ppid: 600,
    startedAt: 1,
    command: 'node ./node_modules/.bin/vite dev',
  };
  let table: ProcessRecord[] = [root];
  let retireSnapshots = 0;
  let armedForRetirement = false;
  const killed: Array<[number, 'SIGTERM' | 'SIGKILL']> = [];
  const h = createSessionManagerTestContext({
    sessionRuntimeIdleMs: 0,
    agentProcessHost: {
      listProcesses: () => {
        if (armedForRetirement && ++retireSnapshots === 2) {
          // Probe (snapshot 1) saw only the provider root; killSession (snapshot 2) sees the new child.
          table = [root, child];
        }
        return Promise.resolve([...table]);
      },
      listWorkingDirectories: async () => new Map(),
      listListeningPorts: async () => new Map(),
      kill: (pid, signal) => {
        killed.push([pid, signal]);
        table = table.filter((row) => row.pid !== pid);
      },
    },
  });
  try {
    h.fixture.seedHistorySummaries([
      sessionSummary({ appSessionId: 'app-parent', providerSessionId: 'provider-parent' }),
    ]);
    writeProviderConversation(h.home, 'provider-parent', 'parent');
    h.runtime.processIds.set('provider-parent', 600);
    await h.handle({ type: 'session.resume', appSessionId: 'app-parent' });
    await h.handle({
      type: 'app.backgroundWork',
      tier: 'hidden',
      focusedAppSessionId: 'app-parent',
      visibleAppSessionIds: ['app-parent'],
    });

    armedForRetirement = true;
    await h.retireIdleSessionRuntimes();
    assert.equal(retireSnapshots, 2, 'both the pre-close probe and killSession snapshot ran');
    assert.deepEqual(killed, [], 'idle retirement must abort before sending any signal');
    assert.deepEqual(providerCloses(h), [], 'runtime stays open and registered');
    assert.equal(
      h.events.some((event) => event.type === 'session.closed' || event.type === 'error'),
      false,
      'deferred retirement emits neither session.closed nor an error toast',
    );

    // Explicit close still terminates the owned child and closes the runtime.
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    await fastForward(t, h.handle({ type: 'session.close', appSessionId: 'app-parent' }));
    t.mock.timers.reset();
    assert.deepEqual(killed, [[700, 'SIGTERM']]);
    assert.deepEqual(providerCloses(h), ['provider-parent']);
  } finally {
    await h.dispose();
  }
});
