import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';

import {
  applySidecarStatus,
  canRunAgents,
  resetRuntimeHealthForTests,
  setTransportHealth,
} from './runtimeHealth';

function replaceGlobal(name: string, value: unknown): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return () => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  };
}

const HEALTHY = {
  lifecycle: 'healthy' as const,
  processAlive: true,
  bridgeResponsive: true,
  lastHeartbeatAt: 1,
  restartCount: 0,
};

beforeEach(() => {
  resetRuntimeHealthForTests();
});

afterEach(() => {
  resetRuntimeHealthForTests();
});

test('Electron with a sidecar supervisor blocks send until the runtime is healthy', () => {
  const restoreWindow = replaceGlobal('window', {
    droidex: {
      sidecarStatus: async () => HEALTHY,
      onSidecarStatus: () => () => undefined,
    },
  });
  try {
    assert.equal(canRunAgents(), false);
    applySidecarStatus(HEALTHY);
    assert.equal(canRunAgents(), false);
    setTransportHealth('connected');
    assert.equal(canRunAgents(), true);
  } finally {
    restoreWindow();
  }
});

test('degraded sidecar still allows send while the transport is up', () => {
  applySidecarStatus({
    ...HEALTHY,
    lifecycle: 'degraded',
    reason: 'heartbeat stale',
  });
  setTransportHealth('connected');
  assert.equal(canRunAgents(), true);
  applySidecarStatus({
    lifecycle: 'restarting',
    processAlive: false,
    bridgeResponsive: false,
    lastHeartbeatAt: 1,
    restartCount: 1,
  });
  assert.equal(canRunAgents(), false);
});
