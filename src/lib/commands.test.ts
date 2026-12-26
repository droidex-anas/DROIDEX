import test from 'node:test';
import assert from 'node:assert/strict';
import { bridge } from './bridge';
import {
  exportSessionMarkdown,
  sendToSession,
  setBackgroundWork,
  setHistoryIndexingIdle,
  settleNeedsYou,
  withdrawSteer,
} from './commands';
import { removeUnusedTemporaryWorktree } from './worktreeCommands';
import { resetRuntimeHealthForTests, setTransportHealth } from './runtimeHealth';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';

// Drives request/reply commands through the bridge singleton with an in-memory
// double; a send uses the ordered lane.
function fakeBridge(): {
  sent: ClientCommand[];
  lanes: Array<'ordered' | 'connected-only'>;
  setConnected: (connected: boolean) => void;
  emit: (event: ServerEvent) => void;
  restore: () => void;
} {
  const listeners = new Set<(event: ServerEvent) => void>();
  const sent: ClientCommand[] = [];
  const lanes: Array<'ordered' | 'connected-only'> = [];
  let connected = true;
  const originalSend = bridge.send.bind(bridge);
  const originalSendIfConnected = bridge.sendIfConnected.bind(bridge);
  const originalSubscribe = bridge.subscribe.bind(bridge);
  bridge.send = (command: ClientCommand): void => {
    sent.push(command);
    lanes.push('ordered');
  };
  bridge.sendIfConnected = (command: ClientCommand): boolean => {
    if (!connected) return false;
    sent.push(command);
    lanes.push('connected-only');
    return true;
  };
  bridge.subscribe = (listener: (event: ServerEvent) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    sent,
    lanes,
    setConnected: (next) => {
      connected = next;
    },
    emit: (event) => {
      for (const listener of [...listeners]) listener(event);
    },
    restore: () => {
      bridge.send = originalSend;
      bridge.sendIfConnected = originalSendIfConnected;
      bridge.subscribe = originalSubscribe;
    },
  };
}

function exportRequestId(sent: ClientCommand[]): string {
  const command = sent.at(-1);
  assert.ok(command?.type === 'session.exportMarkdown');
  return command.requestId;
}

test('history indexing idle samples are ephemeral and use the connected-only lane', () => {
  const fake = fakeBridge();
  try {
    assert.equal(setHistoryIndexingIdle(true), true);
    assert.deepEqual(fake.sent, [{ type: 'history.indexingIdle', isIdle: true }]);
    assert.deepEqual(fake.lanes, ['connected-only']);
    fake.setConnected(false);
    assert.equal(setHistoryIndexingIdle(false), false);
    assert.equal(fake.sent.length, 1);
  } finally {
    fake.restore();
  }
});

test('background work tier samples are ephemeral and use the connected-only lane', () => {
  const fake = fakeBridge();
  try {
    assert.equal(setBackgroundWork('hidden', 'app-1', ['app-1', 'app-2']), true);
    assert.deepEqual(fake.sent, [
      {
        type: 'app.backgroundWork',
        tier: 'hidden',
        focusedAppSessionId: 'app-1',
        visibleAppSessionIds: ['app-1', 'app-2'],
      },
    ]);
    assert.deepEqual(fake.lanes, ['connected-only']);
    fake.setConnected(false);
    assert.equal(setBackgroundWork('hidden', 'app-1', ['app-1']), false);
    assert.equal(fake.sent.length, 1);
  } finally {
    fake.restore();
  }
});

test('lost withdrawal requests can be reasked and only the current receipt restores the full prompt', async () => {
  const fake = fakeBridge();
  try {
    setTransportHealth('connected');
    const pending = withdrawSteer('app-1', 'steer-1');
    const first = fake.sent.at(-1);
    assert.ok(first?.type === 'session.withdrawSteer');
    setTransportHealth('disconnected');
    assert.deepEqual(await pending, { withdrawn: false, lost: true });

    const sendIfConnected = bridge.sendIfConnected;
    bridge.sendIfConnected = () => false;
    assert.deepEqual(await withdrawSteer('app-1', 'steer-1'), { withdrawn: false, lost: true });
    bridge.sendIfConnected = sendIfConnected;
    setTransportHealth('connected');
    const retry = withdrawSteer('app-1', 'steer-1');
    const current = fake.sent.at(-1);
    assert.ok(current?.type === 'session.withdrawSteer');
    const receipt = {
      type: 'session.steerWithdrawn' as const,
      appSessionId: 'app-1',
      steerId: 'steer-1',
      withdrawn: true,
    };
    fake.emit({ ...receipt, requestId: first.requestId, text: 'stale' });
    const text = 'Full prompt\n'.repeat(300);
    const mentions = [{ kind: 'skill' as const, name: 'review', path: '/skills/review' }];
    fake.emit({ ...receipt, requestId: current.requestId, text, mentions });
    assert.deepEqual(await retry, { withdrawn: true, text, mentions });
  } finally {
    fake.restore();
    resetRuntimeHealthForTests();
  }
});

test('exportSessionMarkdown resolves the markdown for its own request id only', async () => {
  const fake = fakeBridge();
  try {
    const pending = exportSessionMarkdown('app-1', 'Chat');
    const requestId = exportRequestId(fake.sent);

    fake.emit({ type: 'session.markdownExported', requestId: 'other', ok: true, markdown: '# no' });
    fake.emit({ type: 'session.markdownExported', requestId, ok: true, markdown: '# yes' });

    assert.equal(await pending, '# yes');
  } finally {
    fake.restore();
  }
});

test('exportSessionMarkdown rejects only on its own unsupported-command error, with the code attached', async () => {
  // Version skew: a foreign unsupported command failing concurrently (or one
  // without a request id) must not reject an unrelated in-flight export, and
  // the rejection carries the code so callers can skip a duplicate toast.
  const fake = fakeBridge();
  try {
    const pending = exportSessionMarkdown('app-1', 'Chat');
    const requestId = exportRequestId(fake.sent);

    let settled = false;
    const watched = pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    fake.emit({
      type: 'error',
      code: 'bridge.unsupported_command',
      requestId: 'someone-else',
      message: 'foreign',
    });
    fake.emit({ type: 'error', code: 'bridge.unsupported_command', message: 'no id' });
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    assert.equal(settled, false);

    fake.emit({
      type: 'error',
      code: 'bridge.unsupported_command',
      requestId,
      message: 'restart now',
    });
    await watched;
    await assert.rejects(pending, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'restart now');
      assert.equal((error as { code?: unknown }).code, 'bridge.unsupported_command');
      return true;
    });
  } finally {
    fake.restore();
  }
});

test('a send carries the pinned Canvas references beside the text, and omits them when none', () => {
  const fake = fakeBridge();
  const canvasContext = {
    designs: [{ designId: 'dsg_hey', revisionId: 'rev_01' }],
    elements: [],
    designSystem: { id: 'droidex', version: 1, mode: 'light' as const },
  };
  try {
    sendToSession('app-1', 'restyle this', { steerId: 'steer-1', canvasContext });
    sendToSession('app-1', 'and this');
    assert.deepEqual(fake.sent, [
      {
        type: 'session.send',
        appSessionId: 'app-1',
        text: 'restyle this',
        steerId: 'steer-1',
        canvasContext,
      },
      { type: 'session.send', appSessionId: 'app-1', text: 'and this' },
    ]);
  } finally {
    fake.restore();
  }
});

test('temporary cleanup uses one expiring sidecar request and cancels on renderer timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const fake = fakeBridge();
  try {
    const timedOut = removeUnusedTemporaryWorktree('/repo/wt', '/repo');
    const request = fake.sent[0];
    assert.ok(request?.type === 'sessions.worktreeRemoval.remove');
    assert.equal(request.budgetMs, 10_000);
    t.mock.timers.tick(20_000);
    assert.equal(await timedOut, 'failed');
    assert.deepEqual(fake.sent[1], {
      type: 'sessions.worktreeRemoval.cancel',
      requestId: request.requestId,
    });
    fake.emit({
      type: 'sessions.worktreeRemoved',
      requestId: request.requestId,
      result: { status: 'removed' },
    });
    for (const status of ['removed', 'removedWithoutReanchor', 'skipped', 'failed'] as const) {
      const result = removeUnusedTemporaryWorktree('/repo/wt', '/repo');
      const command = fake.sent.at(-1);
      assert.ok(command?.type === 'sessions.worktreeRemoval.remove');
      fake.emit({
        type: 'sessions.worktreeRemoved',
        requestId: command.requestId,
        result: { status },
      });
      assert.equal(await result, status);
    }
  } finally {
    fake.restore();
  }
});

test('a Needs You answer settles when its item leaves the list and fails only on its own refusal', async () => {
  resetRuntimeHealthForTests();
  setTransportHealth('connected');
  const fake = fakeBridge();
  const item = {
    id: 7,
    parentAppSessionId: 'parent',
    sourceAppSessionId: 'child',
    createdAt: 1,
    live: true,
    ask: { kind: 'approval' as const, title: 'Run tests', detail: 'npm test' },
  };
  try {
    const refused = settleNeedsYou(7, { decision: 'approve' });
    const sent = fake.sent[0];
    assert.ok(sent.type === 'needsYou.settle');
    assert.deepEqual(sent, {
      type: 'needsYou.settle',
      requestId: sent.requestId,
      itemId: 7,
      decision: 'approve',
    });
    // A list that still holds the item, or another command's failure, settles nothing.
    fake.emit({ type: 'needsYou.items', items: [item] });
    fake.emit({ type: 'error', message: 'Could not rename the chat.' });
    fake.emit({ type: 'error', requestId: 'another', message: 'Turn failed.' });
    fake.emit({ type: 'error', requestId: sent.requestId, message: 'The chat is busy.' });
    await assert.rejects(refused, /^Error: The chat is busy\.$/);

    const settled = settleNeedsYou(7, { decision: 'deny' });
    fake.emit({ type: 'needsYou.items', items: [] });
    await settled;

    // Losing the connection would lose the refusal too.
    const dropped = settleNeedsYou(7, { decision: 'deny' });
    setTransportHealth('disconnected');
    await assert.rejects(dropped, /connection dropped/);
  } finally {
    fake.restore();
    resetRuntimeHealthForTests();
  }
});
