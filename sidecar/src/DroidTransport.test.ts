import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { constants as osConstants, getPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RequestPermissionRequestSchema, type DroidClientTransport } from '@factory/droid-sdk/node';
import {
  createDroidTransport,
  normalizeDroidTransportMessage,
  wrapDroidTransport,
} from './DroidTransport.js';

test('normalizes current CLI permission options before SDK validation', () => {
  const message = {
    jsonrpc: '2.0' as const,
    factoryApiVersion: '1.0.0' as const,
    type: 'request' as const,
    id: 'permission-1',
    method: 'droid.request_permission',
    params: {
      toolUses: [
        {
          toolUse: {
            type: 'tool_use',
            id: 'tool-1',
            input: {},
            name: 'droidex-browser___browser_open',
          },
          confirmationType: 'mcp_tool',
          details: {
            type: 'mcp_tool',
            toolName: 'droidex-browser___browser_open',
            impactLevel: 'low',
          },
        },
      ],
      options: [
        { label: 'Allow once', value: 'proceed_once' },
        { label: 'Allow tool', value: 'proceed_always_tools' },
        { label: 'Allow server', value: 'proceed_always_server' },
        { label: 'Allow file', value: 'proceed_always_file' },
      ],
    },
  };

  const normalized = normalizeDroidTransportMessage(message);

  assert.deepEqual(
    (normalized.params as { options: { value: string }[] }).options.map((option) => option.value),
    ['proceed_once', 'proceed_always', 'proceed_always', 'proceed_always'],
  );
  assert.doesNotThrow(() => RequestPermissionRequestSchema.parse(normalized));
});

test('leaves non-permission messages untouched', () => {
  const message = {
    jsonrpc: '2.0' as const,
    factoryApiVersion: '1.0.0' as const,
    type: 'notification' as const,
    method: 'droid.session_notification',
    params: { text: 'proceed_always_tools' },
  };

  assert.equal(normalizeDroidTransportMessage(message), message);
});

test('processId survives failed SDK cleanup but excludes an exited child', async () => {
  const childProcess: { pid: number; exitCode: number | null; signalCode: NodeJS.Signals | null } =
    {
      pid: 777,
      exitCode: null,
      signalCode: null,
    };
  const inner: DroidClientTransport & {
    managedProcess: { childProcess: typeof childProcess } | null;
    getManagedProcess(): { childProcess: typeof childProcess } | null;
  } = {
    isConnected: true,
    managedProcess: { childProcess },
    getManagedProcess() {
      return this.managedProcess;
    },
    send: async () => {},
    onMessage() {},
    onError() {},
    close: async () => {
      inner.managedProcess = null;
      throw new Error('close failed');
    },
  };
  const transport = wrapDroidTransport(inner);
  assert.equal(transport.processId, 777);
  await assert.rejects(transport.close(), /close failed/);
  assert.equal(transport.processId, 777);
  childProcess.exitCode = 0;
  assert.equal(transport.processId, undefined);
  childProcess.exitCode = null;
  childProcess.signalCode = 'SIGTERM';
  assert.equal(transport.processId, undefined);
});

test('Droid receives exactly the given environment, not the sidecar’s', async (t) => {
  process.env.DROIDEX_TRANSPORT_PRIVATE = 'app-only';
  t.after(() => {
    delete process.env.DROIDEX_TRANSPORT_PRIVATE;
  });
  const report =
    'console.log(JSON.stringify({ jsonrpc: "2.0", factoryApiVersion: "1.0.0", type: "notification", method: "env", params: { private: process.env.DROIDEX_TRANSPORT_PRIVATE ?? null, kept: process.env.KEPT ?? null } }))';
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
  const env = { KEPT: 'yes' };
  const transport = createDroidTransport({
    droidExecPath: executable,
    env,
  });
  const received = new Promise<Record<string, unknown>>((resolve) => {
    transport.onMessage(resolve);
  });
  transport.onError(() => {});
  await transport.connect();
  const message = await received;
  await transport.close();
  assert.deepEqual(message.params, { private: null, kept: 'yes' });
});

test('Droid child runs at lowered OS priority, chains onSpawned, preserves DYLD_*, and reports spawn errors', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), `droid-transport-prio-${process.pid}-`));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  // ProcessTransport passes `exec --input-format ...` to droidExecPath, so using
  // process.execPath (a real native Mach-O binary on macOS) runs `./exec` in cwd.
  writeFileSync(
    join(dir, 'exec'),
    [
      'const { execFileSync } = require("node:child_process");',
      'const { getPriority } = require("node:os");',
      'const pri = process.platform === "darwin" ? Number(execFileSync("ps", ["-o", "pri=", "-p", String(process.pid)], { encoding: "utf8" }).trim()) : null;',
      'console.log(JSON.stringify({ jsonrpc: "2.0", factoryApiVersion: "1.0.0", type: "notification", method: "priority", params: { pid: process.pid, nice: getPriority(0), pri, dyld: process.env.DYLD_LIBRARY_PATH ?? null } }));',
    ].join('\n'),
  );

  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && !entry[0].startsWith('DYLD_'),
    ),
  );
  const spawnedChildren: ChildProcess[] = [];
  const transport = createDroidTransport({
    cwd: dir,
    droidExecPath: process.execPath,
    env: cleanEnv,
    onSpawned: (child) => {
      spawnedChildren.push(child);
    },
  });
  const received = new Promise<Record<string, unknown>>((resolve) => {
    transport.onMessage(resolve);
  });
  transport.onError(() => {});
  await transport.connect();
  const message = await received;
  await transport.close();

  const params = message.params as {
    pid: number;
    nice: number;
    pri: number | null;
    dyld: string | null;
  };
  assert.equal(spawnedChildren.length, 1);
  assert.equal(spawnedChildren[0]?.pid, params.pid);
  const expectedNice = Math.max(getPriority(0), osConstants.priority.PRIORITY_BELOW_NORMAL);
  if (process.platform === 'darwin') {
    assert.ok(
      params.pri !== null && params.pri <= 20,
      `expected Utility QoS pri <= 20, got ${String(params.pri)}`,
    );
  } else {
    assert.equal(params.nice, expectedNice);
  }

  // Throwing from caller onSpawned must still fail connect() and close the child.
  const failingTransport = createDroidTransport({
    cwd: dir,
    droidExecPath: process.execPath,
    env: cleanEnv,
    onSpawned: () => {
      throw new Error('unattested child');
    },
  });
  failingTransport.onError(() => {});
  await assert.rejects(failingTransport.connect(), /unattested child/);

  // DYLD_* in the effective env bypasses SIP taskpolicy so the child keeps it.
  const dyldTransport = createDroidTransport({
    cwd: dir,
    droidExecPath: process.execPath,
    env: { ...cleanEnv, DYLD_LIBRARY_PATH: '/tmp/droid-dyld-test' },
  });
  const dyldReceived = new Promise<Record<string, unknown>>((resolve) => {
    dyldTransport.onMessage(resolve);
  });
  dyldTransport.onError(() => {});
  await dyldTransport.connect();
  const dyldMessage = await dyldReceived;
  await dyldTransport.close();
  const dyldParams = dyldMessage.params as { nice: number; dyld: string | null };
  assert.equal(dyldParams.dyld, '/tmp/droid-dyld-test');
  assert.equal(dyldParams.nice, expectedNice);

  // Tilde `~` / `~/` cwd expands consistently before preflight and SDK spawn.
  if (process.platform !== 'win32') {
    const fakeHome = mkdtempSync(join(tmpdir(), `droid-transport-home-${process.pid}-`));
    const fakeSub = join(fakeHome, 'project');
    mkdirSync(fakeSub);
    symlinkSync(process.execPath, join(fakeSub, 'my-droid'));
    writeFileSync(
      join(fakeSub, 'exec'),
      [
        'const { execFileSync } = require("node:child_process");',
        'const { getPriority } = require("node:os");',
        'const pri = process.platform === "darwin" ? Number(execFileSync("ps", ["-o", "pri=", "-p", String(process.pid)], { encoding: "utf8" }).trim()) : null;',
        'console.log(JSON.stringify({ jsonrpc: "2.0", factoryApiVersion: "1.0.0", type: "notification", method: "priority", params: { cwd: process.cwd(), nice: getPriority(0), pri } }));',
      ].join('\n'),
    );
    const prevHome = process.env.HOME;
    process.env.HOME = fakeHome;
    t.after(() => {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      rmSync(fakeHome, { recursive: true, force: true });
    });

    const tildeTransport = createDroidTransport({
      cwd: '~/project',
      droidExecPath: './my-droid',
      env: { ...cleanEnv, HOME: fakeHome },
    });
    const tildeReceived = new Promise<Record<string, unknown>>((resolve) => {
      tildeTransport.onMessage(resolve);
    });
    tildeTransport.onError(() => {});
    await tildeTransport.connect();
    const tildeMessage = await tildeReceived;
    await tildeTransport.close();
    const tildeParams = tildeMessage.params as { cwd: string; nice: number; pri: number | null };
    assert.equal(realpathSync(tildeParams.cwd), realpathSync(fakeSub));
    if (process.platform === 'darwin') {
      assert.ok(
        tildeParams.pri !== null && tildeParams.pri <= 20,
        `expected Utility QoS pri <= 20 for ~/ cwd, got ${String(tildeParams.pri)}`,
      );
    } else {
      assert.equal(tildeParams.nice, expectedNice);
    }
  }

  // A missing binary must not be hidden behind taskpolicy; surface ENOENT directly.
  const missingTransport = createDroidTransport({
    droidExecPath: join(tmpdir(), `definitely-missing-droid-${process.pid}`),
  });
  const missingError = new Promise<Error>((resolve) => {
    missingTransport.onError(resolve);
  });
  await missingTransport.connect();
  const error = await missingError;
  await missingTransport.close().catch(() => undefined);
  assert.match(error.message, /executable not found|ENOENT/i);
});
