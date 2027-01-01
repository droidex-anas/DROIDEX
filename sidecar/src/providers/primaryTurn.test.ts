import { PrimaryTurnState } from '../PrimaryTurnState.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import { projectToolSet } from '../projects/projectSessionTools.js';
import type { LiveSession } from '../SessionLifecycle.js';
import { fixture as devinFixture } from '../testing/devinProviderFixture.js';
import { transcriptDelta } from '../testing/transcriptEventFixture.js';
import { runPrimaryTurn, type PrimaryTurnDependencies } from './primaryTurn.js';

// A turn whose prompt is still being stored until `storePrompt` is called.
function turnUnderTest() {
  let storePrompt: () => void = () => undefined;
  const streamed: string[] = [];
  const liveSession = {
    summary: { appSessionId: 'app' },
    turn: new PrimaryTurnState(),
    session: {
      // eslint-disable-next-line require-yield -- the turn under test must never reach a stream
      stream: async function* (prompt: string) {
        streamed.push(prompt);
      },
    },
  } as unknown as LiveSession;
  const storing = () =>
    new Promise<void>((resolve) => {
      storePrompt = resolve;
    });
  const dependencies: PrimaryTurnDependencies = {
    eventFlow: { beginTurn: () => undefined, apply: () => undefined },
    context: {
      beginTurn: () => undefined,
      startPolling: () => undefined,
      stopPolling: () => undefined,
      refresh: () => Promise.resolve(),
    },
    timeline: {
      recordPrompt: storing,
      announcePrompt: storing,
      settleStreaming: () => Promise.resolve(),
      appendStatus: () => undefined,
      appendError: () => undefined,
    },
    contextTarget: () => undefined,
    isCurrent: () => true,
    applyDesignToolPolicy: () => Promise.resolve(true),
    updateSummary: () => undefined,
    emitError: () => undefined,
  } as unknown as PrimaryTurnDependencies;
  return { liveSession, dependencies, streamed, storePrompt: () => storePrompt() };
}

test('ACP disconnect before child exit returns the unsent delivery as stale', async (t) => {
  const h = await devinFixture(t);
  const session = await h.create();
  const { liveSession, dependencies } = turnUnderTest();
  liveSession.session = session;
  const typed = liveSession.turn.beginTypedTurn();
  const outcomes: string[] = [];
  await runPrimaryTurn(dependencies, liveSession, {
    prompt: 'unsent',
    appStarted: {},
    refuseTurn: () => false,
    onTurnStart: () => session['client'].connection.close(),
    delivery: {
      isCurrent: () => true,
      accepted: () => outcomes.push('accepted'),
      declined: (reason) => outcomes.push(reason),
    },
  });
  assert.deepEqual(outcomes, ['stale']);
  assert.equal(typed.refused, true);
  assert.equal(session['client'].isClosed, false);
  await session.closed;
});

test('Auto-fix regains its restrictions after a delegated turn finishes during setup', async () => {
  const { liveSession, dependencies, storePrompt } = turnUnderTest();
  const state = liveSession.turn;
  const typed = state.beginTypedTurn();
  let restricted;
  liveSession.session.stream = async function* (_prompt, _mentions, _autoFix, canSend) {
    const reply = state.beginDelegatedTurn(Promise.resolve());
    state.endDelegatedTurn();
    state.releaseDelegatedTurn(reply);
    if (canSend?.()) restricted = typed.autoFix;
    yield { done: true };
  };
  const turn = runPrimaryTurn(dependencies, liveSession, {
    prompt: 'Fix CI',
    autoFix: true,
    refuseTurn: () => false,
  });
  storePrompt();
  await turn;
  assert.equal(restricted, true);
  assert.equal(typed.autoFix, false);
});

test('a turn never gives a Project lead or rescue its removed tools back', async () => {
  for (const role of ['lead', 'rescue', 'worker'] as const) {
    const { liveSession, dependencies, storePrompt } = turnUnderTest();
    liveSession.summary = { ...liveSession.summary, projectTools: projectToolSet(role) };
    liveSession.turn.beginTypedTurn();
    let applied = false;
    dependencies.applyDesignToolPolicy = () => Promise.resolve((applied = true));
    const turn = runPrimaryTurn(dependencies, liveSession, {
      prompt: 'Go on',
      refuseTurn: () => false,
    });
    storePrompt();
    await turn;
    assert.equal(applied, role === 'worker', role);
  }
});

for (const scheduled of [true, false]) {
  test(`a delegated turn during setup ${scheduled ? 'returns a delivery' : 'delays an interactive prompt'}`, async () => {
    const { liveSession, dependencies, streamed, storePrompt } = turnUnderTest();
    const ownership = liveSession.turn.beginTypedTurn();
    const outcomes: string[] = [];
    let starts = 0;
    const state = liveSession.turn;
    liveSession.session.stream = async function* (prompt, _mentions, _autoFix, canSend) {
      if (!state.delegatedTurn) {
        const reply = state.beginDelegatedTurn(Promise.resolve());
        assert.equal(canSend?.(), false);
        state.endDelegatedTurn();
        state.releaseDelegatedTurn(reply);
        return;
      }
      if (canSend?.()) {
        streamed.push(prompt);
        yield { done: true };
      }
    };
    const turn = runPrimaryTurn(dependencies, liveSession, {
      prompt: 'work',
      refuseTurn: () => false,
      onTurnStart: () => starts++,
      delivery: scheduled
        ? {
            isCurrent: () => true,
            accepted: () => outcomes.push('accepted'),
            declined: (reason) => outcomes.push(reason),
          }
        : undefined,
    });
    await new Promise((resolve) => setImmediate(resolve));
    storePrompt();
    await turn;
    assert.equal(starts, 1);
    assert.equal(!!ownership.refused, scheduled);
    assert.deepEqual(streamed, scheduled ? [] : ['work']);
    assert.deepEqual(outcomes, scheduled ? ['stale'] : []);
  });
}

test('a Stop that lands while the prompt is being stored keeps the turn from starting', async () => {
  const { liveSession, dependencies, streamed, storePrompt } = turnUnderTest();

  const turn = runPrimaryTurn(dependencies, liveSession, {
    prompt: 'do the work',
    refuseTurn: () => false,
  });
  liveSession.turn.requestStop();
  storePrompt();
  await turn;

  assert.deepEqual(streamed, []);
});

test('a scheduled delivery withdrawn while its prompt is stored is declined', async () => {
  const { liveSession, dependencies, streamed, storePrompt } = turnUnderTest();
  let current = true;
  const outcomes: string[] = [];
  const delivery = {
    isCurrent: () => current,
    accepted: () => outcomes.push('accepted'),
    declined: () => outcomes.push('declined'),
  };

  const turn = runPrimaryTurn(dependencies, liveSession, {
    prompt: 'from the project',
    refuseTurn: () => false,
    delivery,
    announce: true,
  });
  await new Promise((resolve) => setImmediate(resolve));
  current = false;
  storePrompt();
  await turn;

  assert.deepEqual(streamed, []);
  assert.deepEqual(outcomes, ['declined']);
});

test('a target invalidated while awaiting native ack never writes delivery_accepted', async () => {
  for (const emitStatusBeforeExit of [true, false]) {
    const { liveSession, dependencies } = turnUnderTest();
    liveSession.turn.beginTypedTurn();
    let current = true;
    let enteredStream: () => void = () => undefined;
    const streamEntered = new Promise<void>((resolve) => {
      enteredStream = resolve;
    });
    let releaseStream: () => void = () => undefined;
    const recordedAcks: string[] = [];
    const outcomes: string[] = [];
    dependencies.isCurrent = () => current;
    dependencies.timeline.announcePrompt = () => Promise.resolve();
    dependencies.timeline.canRecordDelivery = () => true;
    dependencies.timeline.recordDeliveryAccepted = (_id, deliveryId) => {
      recordedAcks.push(deliveryId);
      return Promise.resolve();
    };
    liveSession.session.stream = async function* (_prompt, _mentions, _autoFix, canSend) {
      assert.equal(canSend?.(), true);
      enteredStream();
      await new Promise<void>((resolve) => {
        releaseStream = resolve;
      });
      if (emitStatusBeforeExit) {
        yield {
          transcript: {
            id: 'st-stale',
            appSessionId: 'app',
            sourceSessionId: 'app',
            role: 'primary',
            ts: Date.now(),
            kind: 'status',
            text: 'Local permission notice',
          },
        };
      }
    };

    const turn = runPrimaryTurn(dependencies, liveSession, {
      prompt: 'must not ack when stale',
      announce: true,
      deliveryId: `del-stale-${emitStatusBeforeExit ? 'status' : 'empty'}`,
      refuseTurn: () => false,
      delivery: {
        deliveryId: `del-stale-${emitStatusBeforeExit ? 'status' : 'empty'}`,
        isCurrent: () => current,
        accepted: () => outcomes.push('accepted'),
        declined: (reason) => outcomes.push(reason),
      },
    });
    await streamEntered;
    current = false;
    releaseStream();
    await turn;

    assert.deepEqual(recordedAcks, []);
    assert.deepEqual(outcomes, []);
  }
});

test('a turn outlives the chat that asked for it, whose say ends once the provider has the prompt', async () => {
  const { liveSession, dependencies, storePrompt } = turnUnderTest();
  const typed = liveSession.turn.beginTypedTurn();
  let allowed = true;
  liveSession.session.stream = async function* (_prompt, _mentions, _autoFix, canSend) {
    assert.equal(canSend?.(), true);
    // The asking chat goes idle and its runtime is released.
    allowed = false;
    yield { transcript: transcriptDelta('Two bugs') };
    yield { transcript: transcriptDelta(' found.') };
  };
  const turn = runPrimaryTurn(dependencies, liveSession, {
    prompt: 'Review it',
    refuseTurn: () => false,
    stillAllowed: () => allowed,
  });
  storePrompt();
  await turn;
  assert.equal(typed.reportReply, 'Two bugs found.');
});
