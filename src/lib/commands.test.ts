import test from 'node:test';
import assert from 'node:assert/strict';
import { bridge } from './bridge';
import { exportSessionMarkdown, settleNeedsYou, withdrawSteer } from './commands';
import { removeUnusedTemporaryWorktree } from './worktreeCommands';
import { resetRuntimeHealthForTests, setTransportHealth } from './runtimeHealth';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';

// Drives request/reply commands through the bridge singleton with an in-memory double.
function fakeBridge(): {
  sent: ClientCommand[];
  emit: (event: ServerEvent) => void;
  restore: () => void;
} {
  const listeners = new Set<(event: ServerEvent) => void>();
  const sent: ClientCommand[] = [];
  const originalSend = bridge.send.bind(bridge);
  const originalSendIfConnected = bridge.sendIfConnected.bind(bridge);
  const originalSubscribe = bridge.subscribe.bind(bridge);
  bridge.send = (command: ClientCommand): void => {
    sent.push(command);
  };
  bridge.sendIfConnected = (command: ClientCommand): boolean => {
    sent.push(command);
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
