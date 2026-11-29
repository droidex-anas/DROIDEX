import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  LiveRuntimeJournal,
  liveRuntimeJournalPath,
  systemBootedAt,
  type LiveChildIdentity,
  type LiveSessionIdentity,
} from './liveRuntimeJournal.js';
import { SessionAdoption } from './sessionAdoption.js';
import { SESSION_RUNTIME_IDLE_RETIREMENT_MS } from './sessionRuntimeRetirement.js';
import type { SessionSummary } from '@droidex/protocol';
import { sessionSummary } from './testing/sessionSummaryFixture.js';
import { drain, harness, summary as projectSummary } from './testing/projectServiceHarness.js';
import type { Project } from './projects/types.js';

const NOW = 4_000_000_000;

type AdoptionOptions = ConstructorParameters<typeof SessionAdoption>[0];

function summary(appSessionId: string, phase: SessionSummary['phase'] = 'running'): SessionSummary {
  return sessionSummary({
    appSessionId,
    providerSessionId: `provider-${appSessionId}`,
    phase,
    streaming: phase === 'running',
  });
}

/** A live-runtime journal in a scratch directory removed after the test. */
function scratchJournal(t: TestContext): { dir: string; journal: LiveRuntimeJournal } {
  const dir = mkdtempSync(join(tmpdir(), 'adoption-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, journal: new LiveRuntimeJournal(liveRuntimeJournalPath(dir)) };
}

/** Known stored sessions, with nothing live or resumed unless overridden. */
function createAdoption(
  journal: LiveRuntimeJournal,
  overrides: Partial<AdoptionOptions> = {},
): SessionAdoption {
  return new SessionAdoption({
    journal,
    registry: {
      liveSessionsSnapshot: () => [],
      getCanonicalSummary: (id) => summary(id),
      getLive: () => undefined,
    },
    lifecycle: { resume: async () => undefined, continueTurn: () => undefined },
    historyReady: () => Promise.resolve(),
    isShutdownStarted: () => false,
    liveChildren: () => [],
    recordedProcesses: () => [],
    reapProcesses: () => Promise.resolve(),
    persistSummaries: () => undefined,
    appendStatus: () => undefined,
    sessionRuntimeIdleMs: SESSION_RUNTIME_IDLE_RETIREMENT_MS,
    now: () => NOW,
    ...overrides,
  });
}

function runningIdentity(appSessionId: string): LiveSessionIdentity {
  return {
    appSessionId,
    providerSessionId: `provider-${appSessionId}`,
    phase: 'running',
    streaming: true,
    lastActiveAt: 1,
  };
}

test('failed provider adoption marks the session interrupted instead of running', async (t) => {
  const { journal } = scratchJournal(t);
  journal.write({ sessions: [runningIdentity('app-1')], children: [], processes: [] });
  let historical = {
    ...summary('app-1'),
    modelId: 'gpt-6-luna',
    reasoningEffort: 'low' as const,
  };
  let finishResume = (): void => undefined;
  const resumed = new Promise<void>((resolve) => {
    finishResume = resolve;
  });
  let noteStarted = (): void => undefined;
  const started = new Promise<void>((resolve) => {
    noteStarted = resolve;
  });
  const persisted: SessionSummary[] = [];
  const statuses: string[] = [];
  const adoption = createAdoption(journal, {
    registry: {
      liveSessionsSnapshot: () => [],
      getCanonicalSummary: () => historical,
      getLive: () => undefined,
    },
    lifecycle: {
      continueTurn: () => undefined,
      resume: async () => {
        noteStarted();
        await resumed;
        return undefined;
      },
    },
    persistSummaries: (sessions) => {
      persisted.push(...sessions);
    },
    appendStatus: (_appSessionId, text) => {
      statuses.push(text);
    },
  });

  const pending = adoption.adopt();
  await started;
  historical = { ...historical, modelId: 'gpt-6.1-sol' };
  finishResume();
  const result = await pending;
  assert.equal(result.interrupted.length, 1);
  assert.equal(persisted[0]?.phase, 'paused');
  assert.equal(persisted[0]?.streaming, false);
  assert.equal(persisted[0]?.modelId, 'gpt-6.1-sol');
  assert.match(persisted[0]?.interruptReason ?? '', /could not reconnect/);
  assert.equal(statuses.length, 1);
});

test('failed history reconciliation reaps old processes without overwriting session metadata', async (t) => {
  const { journal } = scratchJournal(t);
  const identity = runningIdentity('design-chat');
  const process = { appSessionId: 'design-chat', pid: 4321, startedAt: 2 };
  journal.write({ sessions: [identity], children: [], processes: [process] });
  const actions: string[] = [];
  const reaped: unknown[] = [];
  const failure = new Error('History reconciliation failed');
  const adoption = createAdoption(journal, {
    reapProcesses: async (processes) => {
      reaped.push(processes);
      actions.push('reap');
    },
    historyReady: async () => {
      throw failure;
    },
    lifecycle: {
      continueTurn: () => undefined,
      resume: async () => {
        actions.push('resume');
        return undefined;
      },
    },
    persistSummaries: () => {
      actions.push('persist');
    },
  });

  await assert.rejects(adoption.adopt(), failure);
  assert.deepEqual(actions, ['reap']);
  assert.deepEqual(reaped, [[process]]);
  assert.deepEqual(journal.read().sessions, [identity]);
});

test('adoption waits for stored provenance and never invents a harness for a missing session', async (t) => {
  const { journal } = scratchJournal(t);
  journal.write({
    sessions: [runningIdentity('codex'), runningIdentity('missing')],
    children: [],
    processes: [],
  });
  const native = {
    ...summary('codex'),
    provider: 'codex' as const,
    resumeId: 'native-thread',
    modelId: 'gpt-6-luna',
    reasoningEffort: 'low' as const,
  };
  let finishHistory = (): void => undefined;
  const ready = new Promise<void>((resolve) => {
    finishHistory = resolve;
  });
  let loaded = false;
  const resumed: string[] = [];
  const persisted: SessionSummary[] = [];
  const adoption = createAdoption(journal, {
    historyReady: () => ready,
    registry: {
      liveSessionsSnapshot: () => [],
      getCanonicalSummary: (id) => (loaded && id === 'codex' ? native : undefined),
      getLive: () => undefined,
    },
    lifecycle: {
      continueTurn: () => undefined,
      resume: async (id) => {
        resumed.push(id);
        return undefined;
      },
    },
    persistSummaries: (summaries) => {
      persisted.push(...summaries);
    },
  });
  const pending = adoption.adopt();
  await Promise.resolve();
  assert.deepEqual(resumed, []);
  loaded = true;
  finishHistory();
  const result = await pending;
  assert.deepEqual(resumed, ['codex']);
  assert.deepEqual(
    persisted.map(({ appSessionId, provider, modelId, reasoningEffort, resumeId }) => ({
      appSessionId,
      provider,
      modelId,
      reasoningEffort,
      resumeId,
    })),
    [
      {
        appSessionId: 'codex',
        provider: 'codex',
        modelId: 'gpt-6-luna',
        reasoningEffort: 'low',
        resumeId: 'native-thread',
      },
    ],
  );
  assert.equal(result.interrupted.length, 2);
  assert.match(
    result.interrupted.find((record) => record.appSessionId === 'missing')?.reason ?? '',
    /metadata.*unavailable/i,
  );
});

test('boot adoption leaves a newly opened chat or a shutting-down app untouched', async (t) => {
  for (const departure of ['opened', 'shutdown'] as const) {
    const { journal } = scratchJournal(t);
    journal.write({ sessions: [runningIdentity('app-current')], children: [], processes: [] });
    const current = { summary: summary('app-current') };
    let finishHistory = (): void => undefined;
    const ready = new Promise<void>((resolve) => {
      finishHistory = resolve;
    });
    let departed = false;
    const effects: string[] = [];
    const adoption = createAdoption(journal, {
      historyReady: () => ready,
      isShutdownStarted: () => departed && departure === 'shutdown',
      registry: {
        liveSessionsSnapshot: () => (departed && departure === 'opened' ? [current] : []),
        getCanonicalSummary: () => summary('app-current'),
        getLive: () => (departed && departure === 'opened' ? current : undefined),
      },
      lifecycle: {
        continueTurn: () => undefined,
        resume: async () => {
          effects.push('resumed');
          return current;
        },
      },
      persistSummaries: () => {
        effects.push('persisted');
      },
      appendStatus: () => effects.push('status'),
    });
    const pending = adoption.adopt();
    await Promise.resolve();
    departed = true;
    finishHistory();
    assert.deepEqual((await pending).interrupted, [], departure);
    assert.deepEqual(effects, [], departure);
    assert.equal(current.summary.phase, 'running', departure);
    assert.equal(current.summary.streaming, true, departure);
  }
});

test('a resumed session continues only a turn that was streaming, without a notice', async (t) => {
  for (const streaming of [true, false]) {
    const { journal } = scratchJournal(t);
    journal.write({
      sessions: [{ ...runningIdentity('app-2'), streaming, lastActiveAt: NOW }],
      children: [],
      processes: [],
    });
    const live = { summary: { ...summary('app-2'), streaming: false } };
    let isLive = false;
    const continued: string[] = [];
    const persisted: SessionSummary[] = [];
    const statuses: string[] = [];
    const adoption = createAdoption(journal, {
      registry: {
        liveSessionsSnapshot: () => (isLive ? [live] : []),
        getCanonicalSummary: () => live.summary,
        getLive: () => (isLive ? live : undefined),
      },
      lifecycle: {
        continueTurn: (id, prompt) => continued.push(`${id}: ${prompt}`),
        resume: async () => {
          isLive = true;
          return live;
        },
      },
      persistSummaries: (sessions) => {
        persisted.push(...sessions);
      },
      appendStatus: (_id, text) => statuses.push(text),
    });

    const result = await adoption.adopt();
    assert.ok(isLive, 'the settled runtime is resumed rather than retired');
    assert.deepEqual(
      continued,
      streaming
        ? [
            'app-2: <system-notification>DROIDEX restarted while you were working. Continue from where you stopped; your worktree and history are intact.</system-notification>',
          ]
        : [],
      String(streaming),
    );
    assert.deepEqual(result.interrupted, []);
    assert.deepEqual(statuses, []);
    assert.equal(live.summary.interruptReason, undefined);
    // A live summary has one owner, so adoption never stores a copy of its own.
    assert.deepEqual(persisted, []);
  }
});

test('an interrupted journal entry cannot reopen a finished or paused session phase', async (t) => {
  for (const phase of ['completed', 'failed', 'paused'] as const) {
    const id = `finished-${phase}`;
    const { journal } = scratchJournal(t);
    journal.write({
      sessions: [{ ...runningIdentity(id), phase }],
      children: [],
      processes: [],
    });
    const persisted: SessionSummary[] = [];
    const adoption = createAdoption(journal, {
      registry: {
        liveSessionsSnapshot: () => [],
        getCanonicalSummary: () => summary(id, phase),
        getLive: () => undefined,
      },
      persistSummaries: (sessions) => {
        persisted.push(...sessions);
      },
    });

    await adoption.adopt();
    assert.equal(persisted.length, 1, phase);
    assert.equal(persisted[0]?.phase, phase);
    assert.equal(persisted[0]?.streaming, false);
    assert.match(persisted[0]?.interruptReason ?? '', /turn did not continue/, phase);
  }
});

test('a completed or failed boot resume cannot pause a replacement runtime', async (t) => {
  for (const outcome of ['completed', 'failed'] as const) {
    const { journal } = scratchJournal(t);
    journal.write({ sessions: [runningIdentity('app-race')], children: [], processes: [] });
    const old = { summary: summary('app-race') };
    const replacement = { summary: summary('app-race') };
    const state: { current?: typeof old } = {};
    let finishResume = (): void => undefined;
    const ready = new Promise<void>((resolve) => {
      finishResume = resolve;
    });
    let noteStarted = (): void => undefined;
    const started = new Promise<void>((resolve) => {
      noteStarted = resolve;
    });
    const effects: string[] = [];
    const adoption = createAdoption(journal, {
      registry: {
        liveSessionsSnapshot: () => (state.current ? [state.current] : []),
        getCanonicalSummary: () => old.summary,
        getLive: () => state.current,
      },
      lifecycle: {
        continueTurn: () => undefined,
        resume: async () => {
          noteStarted();
          await ready;
          if (outcome === 'failed') throw new Error('old runtime failed');
          return old;
        },
      },
      persistSummaries: () => {
        effects.push('persisted');
      },
      appendStatus: () => effects.push('status'),
    });
    const pending = adoption.adopt();
    await started;
    state.current = replacement;
    finishResume();
    assert.deepEqual((await pending).interrupted, [], outcome);
    assert.deepEqual(effects, [], outcome);
    assert.equal(replacement.summary.phase, 'running', outcome);
    assert.equal(replacement.summary.streaming, true, outcome);
  }
});

test('project restart continues only an interrupted turn, once, and preserves a finished project', async (t) => {
  function project(id: string, lead: string, workers: string[], done?: Project['done']): Project {
    return {
      id,
      title: `${id} project`,
      paused: false,
      launching: 0,
      plan: [],
      todos: [],
      pending: [],
      ...(done ? { done } : {}),
      threads: [lead, ...workers].map((appSessionId, index) => ({
        appSessionId,
        ownerAppSessionId: index ? lead : undefined,
        title: appSessionId,
        reply: index ? 'Done' : '',
        waiting: false,
      })),
    };
  }
  const finished = project('finished', 'finished-lead', ['finished-one', 'finished-two'], {
    at: NOW - 1,
    outcome: 'Shipped',
  });
  const working = project('working', 'working-lead', ['interrupted', 'idle-paused']);
  const h = await harness(t, [finished, working], false);
  for (const thread of [...finished.threads, ...working.threads]) {
    h.sessions.set(thread.appSessionId, {
      ...projectSummary(thread.appSessionId),
      providerSessionId: `provider-${thread.appSessionId}`,
      phase: thread.appSessionId === 'idle-paused' ? 'paused' : 'running',
      streaming: thread.appSessionId === 'interrupted',
      updatedAt: NOW,
    });
  }
  const { journal } = scratchJournal(t);
  journal.write({
    sessions: [...h.sessions.values()]
      .filter((session) => !session.appSessionId.endsWith('-lead'))
      .map((session) => ({
        ...runningIdentity(session.appSessionId),
        phase: session.phase,
        streaming: session.streaming === true,
        lastActiveAt: NOW,
      })),
    children: [],
    processes: [],
  });
  const live = new Map<string, { summary: SessionSummary }>();
  const continued: string[] = [];
  const adoption = createAdoption(journal, {
    registry: {
      liveSessionsSnapshot: () => [...live.values()],
      getCanonicalSummary: (id) => h.sessions.get(id),
      getLive: (id) => live.get(id),
    },
    lifecycle: {
      continueTurn: (id) => continued.push(id),
      resume: async (id) => {
        const summary = h.sessions.get(id);
        if (!summary || id === 'idle-paused') return undefined;
        const session = { summary };
        live.set(id, session);
        return session;
      },
    },
    persistSummaries: (sessions) => {
      for (const session of sessions) h.sessions.set(session.appSessionId, session);
    },
  });

  await adoption.adopt();
  h.projects.historyReady();
  await drain();

  // The resumed thread continues its own turn, so the project sends no second nudge.
  assert.deepEqual(continued, ['interrupted']);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.projects.list().find(({ id }) => id === finished.id)?.done, finished.done);
  assert.deepEqual(h.steered, []);
});

test('running children are marked interrupted and written out of the live journal', async (t) => {
  const { journal } = scratchJournal(t);
  const child = {
    parentAppSessionId: 'app-3',
    childSessionId: 'child-1',
    status: 'running' as const,
  };
  journal.write({ sessions: [], children: [child], processes: [] });
  const liveChildren = [child];
  const adoption = createAdoption(journal, { liveChildren: () => liveChildren });

  const result = await adoption.adopt();
  assert.equal(result.interrupted[0]?.childSessionId, 'child-1');
  assert.match(result.interrupted[0]?.reason ?? '', /child agent did not continue/);

  liveChildren.length = 0;
  adoption.persistLiveSet();
  assert.deepEqual(journal.read().children, []);
});

// Adoption spawns a provider process per journalled session. These cover the
// sessions it must not spawn one for, because the first retirement sweep would
// release it moments later, and the ones it must still spawn one for however
// long they have been idle.
interface BootCase {
  identity?: Partial<LiveSessionIdentity>;
  children?: LiveChildIdentity[];
}

function bootAdoption(t: TestContext, options: BootCase = {}) {
  const identity: LiveSessionIdentity = {
    appSessionId: 'app-boot',
    providerSessionId: 'provider-app-boot',
    phase: 'completed',
    streaming: false,
    lastActiveAt: NOW - SESSION_RUNTIME_IDLE_RETIREMENT_MS - 1,
    ...options.identity,
  };
  const { journal } = scratchJournal(t);
  journal.write({ sessions: [identity], children: options.children ?? [], processes: [] });
  const resumed: string[] = [];
  const adoption = createAdoption(journal, {
    registry: {
      liveSessionsSnapshot: () => [],
      getCanonicalSummary: () => summary(identity.appSessionId, 'completed'),
      getLive: () => undefined,
    },
    lifecycle: {
      continueTurn: () => undefined,
      resume: async (appSessionId: string) => {
        resumed.push(appSessionId);
        return { summary: summary(appSessionId) };
      },
    },
  });
  return { adoption, journal, resumed };
}

test('a settled session idle past the budget is not given a provider process at boot', async (t) => {
  const { adoption, journal, resumed } = bootAdoption(t);
  const result = await adoption.adopt();

  assert.deepEqual(resumed, []);
  // Nothing was interrupted, so the user is told nothing: the session is a
  // reopenable entry with its transcript, exactly as a retired one is.
  assert.deepEqual(result.interrupted, []);
  assert.deepEqual(journal.read().sessions, []);
});

test('boot resumes only the three most recently active settled sessions and an in-flight session', async (t) => {
  const { journal } = scratchJournal(t);
  const sessions = [5, 1, 4, 2, 3].map(
    (minutesIdle): LiveSessionIdentity => ({
      appSessionId: `settled-${minutesIdle}`,
      providerSessionId: `provider-settled-${minutesIdle}`,
      phase: 'completed',
      streaming: false,
      lastActiveAt: NOW - minutesIdle * 60_000,
    }),
  );
  sessions.push(runningIdentity('streaming'));
  journal.write({ sessions, children: [], processes: [] });
  const resumed: string[] = [];
  const adoption = createAdoption(journal, {
    lifecycle: {
      continueTurn: () => undefined,
      resume: async (appSessionId) => {
        resumed.push(appSessionId);
        return { summary: summary(appSessionId) };
      },
    },
  });

  await adoption.adopt();

  assert.equal(resumed.length, 4);
  assert.deepEqual([...resumed].sort(), ['settled-1', 'settled-2', 'settled-3', 'streaming']);
});

test('boot skips a settled session that reaches its idle deadline while an earlier resume awaits', async (t) => {
  const { journal } = scratchJournal(t);
  journal.write({
    sessions: [
      runningIdentity('first'),
      {
        appSessionId: 'settled',
        providerSessionId: 'provider-settled',
        phase: 'completed',
        streaming: false,
        lastActiveAt: NOW - SESSION_RUNTIME_IDLE_RETIREMENT_MS + 1,
      },
    ],
    children: [],
    processes: [],
  });
  let finishFirst = (): void => undefined;
  const firstResume = new Promise<void>((resolve) => {
    finishFirst = resolve;
  });
  let noteStarted = (): void => undefined;
  const started = new Promise<void>((resolve) => {
    noteStarted = resolve;
  });
  let now = NOW;
  const resumed: string[] = [];
  const adoption = createAdoption(journal, {
    now: () => now,
    lifecycle: {
      continueTurn: () => undefined,
      resume: async (appSessionId) => {
        resumed.push(appSessionId);
        if (appSessionId === 'first') {
          noteStarted();
          await firstResume;
        }
        return { summary: summary(appSessionId) };
      },
    },
  });

  const adopting = adoption.adopt();
  await started;
  now += 1;
  finishFirst();
  await adopting;

  assert.deepEqual(resumed, ['first']);
});

test('a session still needed is given its runtime back however long it has been idle', async (t) => {
  const cases: [string, BootCase][] = [
    ['awaiting plan approval', { identity: { phase: 'awaiting_plan_approval' } }],
    [
      'children still running',
      {
        children: [
          { parentAppSessionId: 'app-boot', childSessionId: 'child-1', status: 'running' },
        ],
      },
    ],
  ];
  for (const [label, options] of cases) {
    const { adoption, resumed } = bootAdoption(t, options);
    await adoption.adopt();
    assert.deepEqual(resumed, ['app-boot'], label);
  }
});

test('the journal carries when each live session was last active, and drops an entry without it', (t) => {
  const { dir, journal } = scratchJournal(t);
  const live = { summary: { ...summary('app-journal', 'completed'), updatedAt: 12_345 } };
  const adoption = createAdoption(journal, {
    registry: {
      liveSessionsSnapshot: () => [live],
      getCanonicalSummary: () => live.summary,
      getLive: () => live,
    },
    lifecycle: { resume: async () => live, continueTurn: () => undefined },
  });

  adoption.persistLiveSet();
  assert.equal(journal.read().sessions[0]?.lastActiveAt, 12_345);

  // A journal entry without it cannot be judged against the budget, so it is
  // not a journal entry, though the children journalled beside it are kept.
  // Only DROIDEX writes this file.
  const withoutLastActive = {
    appSessionId: 'app-journal',
    providerSessionId: 'provider-app-journal',
    phase: 'completed',
    streaming: false,
  };
  const child = {
    parentAppSessionId: 'app-journal',
    childSessionId: 'worker-1',
    status: 'running',
  };
  writeFileSync(
    liveRuntimeJournalPath(dir),
    JSON.stringify({ sessions: [withoutLastActive], children: [child] }),
  );
  assert.deepEqual(journal.read().sessions, []);
  assert.deepEqual(
    journal.read().children.map((entry) => entry.childSessionId),
    ['worker-1'],
  );

  // A missing journal is an empty live set.
  assert.deepEqual(new LiveRuntimeJournal(liveRuntimeJournalPath(join(dir, 'none'))).read(), {
    sessions: [],
    children: [],
    processes: [],
  });
});

test('a turn starting or settling reaches the journal the next run adopts from', (t) => {
  const { journal } = scratchJournal(t);
  const live = { summary: { ...summary('app-turn', 'paused'), streaming: false } };
  const adoption = createAdoption(journal, {
    registry: {
      liveSessionsSnapshot: () => [live],
      getCanonicalSummary: () => live.summary,
      getLive: () => live,
    },
  });
  adoption.persistLiveSet();

  for (const streaming of [true, false]) {
    live.summary = { ...live.summary, streaming };
    adoption.observeSummary(live.summary);
    assert.equal(journal.read().sessions[0]?.streaming, streaming);
  }
});

test('a journal another running sidecar owns is not reaped, adopted or overwritten', async (t) => {
  const { journal } = scratchJournal(t);
  const owned = {
    owner: { pid: process.ppid, bootedAt: systemBootedAt() },
    sessions: [runningIdentity('app-live')],
    children: [],
    processes: [{ appSessionId: 'app-live', pid: process.ppid, startedAt: 1 }],
  };
  journal.write(owned);
  let reaped = false;
  let resumed = false;
  const adoption = createAdoption(journal, {
    reapProcesses: async () => {
      reaped = true;
    },
    lifecycle: {
      continueTurn: () => undefined,
      resume: async () => {
        resumed = true;
        return undefined;
      },
    },
  });

  assert.deepEqual(await adoption.adopt(), { interrupted: [] });
  adoption.persistLiveSet();
  assert.equal(reaped, false);
  assert.equal(resumed, false);
  assert.deepEqual(journal.read(), owned);
});

test('an owner pid recorded before the machine restarted does not hold the journal', async (t) => {
  const { journal } = scratchJournal(t);
  journal.write({
    owner: { pid: process.ppid, bootedAt: 1 },
    sessions: [],
    children: [],
    processes: [{ appSessionId: 'app-old', pid: 4242, startedAt: 1 }],
  });
  let reaped = false;
  const adoption = createAdoption(journal, {
    reapProcesses: async () => {
      reaped = true;
    },
  });

  await adoption.adopt();
  assert.equal(reaped, true);
  assert.equal(journal.read().owner?.pid, process.pid);
});
