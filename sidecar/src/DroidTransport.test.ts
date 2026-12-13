import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { constants as osConstants, getPriority, tmpdir } from 'node:os';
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

test('Droid daemon runs at lowered OS priority, preserves DYLD_*, and reports spawn errors', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), `droid-transport-prio-${process.pid}-`));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const daemonProbe = join(dir, 'daemon.cjs');
  writeFileSync(
    daemonProbe,
    [
      'const { execFileSync } = require("node:child_process");',
      'const { getPriority } = require("node:os");',
      'const pri = process.platform === "darwin" ? Number(execFileSync("ps", ["-o", "pri=", "-p", String(process.pid)], { encoding: "utf8" }).trim()) : null;',
      'process.send({ type: "factory.daemon.ready" });',
      'process.on("message", () => {',
      '  process.send(JSON.stringify({',
      '    jsonrpc: "2.0", factoryApiVersion: "1.0.0", type: "notification", method: "priority",',
      '    params: { nice: getPriority(0), pri, dyld: process.env.DYLD_LIBRARY_PATH ?? null },',
      '  }));',
      '});',
    ].join('\n'),
  );

  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && !entry[0].startsWith('DYLD_'),
    ),
  );
  // Passing a script via droidExecExtraArgs lets process.execPath (a real native
  // Mach-O binary on macOS) run the probe while still receiving `daemon --listen ipc ...`.
  const daemon = await spawnDroidDaemon({
    droidExecPath: process.execPath,
    droidExecExtraArgs: [daemonProbe],
    env: cleanEnv,
  });
  let closeExitedUnexpectedly = false;
  daemon.onExit(() => {
    closeExitedUnexpectedly = true;
  });
  const message = await probeDaemon(daemon);
  assert.equal(daemon.isAlive(), true);
  await daemon.close();
  assert.equal(daemon.isAlive(), false);
  assert.equal(closeExitedUnexpectedly, false);

  const params = message.params as { nice: number; pri: number | null; dyld: string | null };
  const expectedNice = Math.max(getPriority(0), osConstants.priority.PRIORITY_BELOW_NORMAL);
  if (process.platform === 'darwin') {
    assert.ok(
      params.pri !== null && params.pri <= 20,
      `expected Utility QoS pri <= 20, got ${String(params.pri)}`,
    );
  } else {
    assert.equal(params.nice, expectedNice);
  }

  // DYLD_* in the effective env bypasses SIP taskpolicy so the child keeps it.
  const dyldDaemon = await spawnDroidDaemon({
    droidExecPath: process.execPath,
    droidExecExtraArgs: [daemonProbe],
    env: { ...cleanEnv, DYLD_LIBRARY_PATH: '/tmp/droid-dyld-test' },
  });
  const dyldMessage = await probeDaemon(dyldDaemon);
  await dyldDaemon.close();
  const dyldParams = dyldMessage.params as { nice: number; dyld: string | null };
  assert.equal(dyldParams.dyld, '/tmp/droid-dyld-test');
  assert.equal(dyldParams.nice, expectedNice);

  // A missing binary must not be hidden behind taskpolicy; surface ENOENT directly.
  await assert.rejects(
    spawnDroidDaemon({
      droidExecPath: join(tmpdir(), `definitely-missing-droid-${process.pid}`),
    }),
    /executable not found|ENOENT/i,
  );
});
