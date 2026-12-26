import assert from 'node:assert/strict';
import { chmodSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { IPC_DAEMON_URL, type JsonRpcMessage } from '@factory/droid-sdk/node';
import { spawnDroidDaemon } from './DroidTransport.js';

async function probeDaemon(
  daemon: Awaited<ReturnType<typeof spawnDroidDaemon>>,
): Promise<Record<string, unknown>> {
  const received = new Promise<Record<string, unknown>>((resolve) => {
    daemon.transport.on('message', (msg) => resolve(msg as unknown as Record<string, unknown>));
  });
  await daemon.transport.connect(IPC_DAEMON_URL);
  daemon.transport.send({
    jsonrpc: '2.0',
    factoryApiVersion: '1.0.0',
    type: 'notification',
    method: 'probe',
  } as unknown as JsonRpcMessage);
  return received;
}

test('Droid daemon receives exactly the given environment, not the sidecar’s', async (t) => {
  process.env.DROIDEX_TRANSPORT_PRIVATE = 'app-only';
  t.after(() => {
    delete process.env.DROIDEX_TRANSPORT_PRIVATE;
  });
  const report = [
    'process.send({ type: "factory.daemon.ready" });',
    'process.on("message", () => {',
    '  process.send(JSON.stringify({',
    '    jsonrpc: "2.0", factoryApiVersion: "1.0.0", type: "notification", method: "env",',
    '    params: {',
    '      private: process.env.DROIDEX_TRANSPORT_PRIVATE ?? null,',
    '      kept: process.env.KEPT ?? null,',
    '      autoUpdate: process.env.FACTORY_DROID_AUTO_UPDATE_ENABLED ?? null,',
    '    },',
    '  }));',
    '});',
  ].join(' ');
  const executable = join(tmpdir(), `droid-transport-probe-${process.pid}.sh`);
  writeFileSync(executable, `#!/bin/sh\nexec ${process.execPath} -e '${report}' "$@"\n`);
  chmodSync(executable, 0o755);
  t.after(() => {
    try {
      unlinkSync(executable);
    } catch {
      // Best-effort cleanup of the temporary executable.
    }
  });

  const daemon = await spawnDroidDaemon({
    droidExecPath: executable,
    env: { KEPT: 'yes' },
  });
  try {
    const message = await probeDaemon(daemon);
    assert.deepEqual(message.params, { private: null, kept: 'yes', autoUpdate: 'false' });
  } finally {
    await daemon.close();
  }
});
