import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';

const CHILD_SCRIPT = `
import { requestFactoryApiKey } from './src/factoryApiKeyHandoff.ts';
requestFactoryApiKey().then((key) => console.log(key === null ? 'null' : 'key'));
`;

type HandoffChild = {
  child: ChildProcess;
  requests: number;
  requestSeen: Promise<void>;
};

function spawnHandoffChild(): HandoffChild {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', CHILD_SCRIPT],
    { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
  );
  const probe = { child, requests: 0, requestSeen: Promise.resolve() };
  let seen!: () => void;
  probe.requestSeen = new Promise<void>((resolve) => {
    seen = resolve;
  });
  child.on('message', (message) => {
    if (
      message !== null &&
      typeof message === 'object' &&
      (message as Record<string, unknown>).type === 'factoryApiKey.request'
    ) {
      probe.requests += 1;
      seen();
    }
  });
  return probe;
}

async function exitWithin(child: ChildProcess, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('handoff child did not exit before the deadline')),
      timeoutMs,
    );
    timer.unref();
  });
  try {
    await Promise.race([once(child, 'exit'), deadline]);
  } finally {
    clearTimeout(timer!);
  }
}

function cleanup(child: ChildProcess): void {
  if (!child.killed) child.kill();
}

test('an unanswered handoff settles as no key once, inside its bound', async () => {
  const probe = spawnHandoffChild();
  try {
    await probe.requestSeen;
    await exitWithin(probe.child, 3_000);
    assert.equal(probe.requests, 1);
  } finally {
    cleanup(probe.child);
  }
});

test('IPC disconnect settles the handoff as no key without a retry', async () => {
  const probe = spawnHandoffChild();
  try {
    await probe.requestSeen;
    probe.child.disconnect();
    await exitWithin(probe.child, 1_000);
    assert.equal(probe.requests, 1);
  } finally {
    cleanup(probe.child);
  }
});
