import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WorkerEngine } from './workerEngine.js';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function waitUntil(check: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  if (check()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const poll = setInterval(() => {
      if (check() || Date.now() >= deadline) {
        clearInterval(poll);
        resolve(check());
      }
    }, 50);
  });
}

test('WorkerEngine starts lazily in isolation, recovers from crash, and stops when idle', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-worker-engine-'));
  const dataDir = join(root, 'engine');
  const engine = new WorkerEngine({
    dataDir,
    idleMs: 250,
    idleCheckMs: 50,
    env: {
      ...process.env,
      HOME: join(root, 'home'),
      XDG_DATA_HOME: join(root, 'xdg'),
    },
  });
  t.after(async () => {
    await engine.close();
    await rm(root, { recursive: true, force: true });
  });

  assert.equal(engine.isRunning, false);

  const first = await engine.ensure();
  const firstPid = engine.pid;
  assert.ok(firstPid && isAlive(firstPid));
  const health = (await (
    await fetch(`http://127.0.0.1:${String(first.port)}/health?token=${first.token}`)
  ).json()) as { ok: boolean; workingSessions: number; waitingSessions: number };
  assert.equal(health.ok, true);
  assert.equal(health.workingSessions, 0);
  assert.equal(health.waitingSessions, 0);
  assert.equal(existsSync(join(dataDir, 'link')), false);

  // Crash recovery: killing the engine does not break the supervisor; next need restarts it.
  process.kill(firstPid, 'SIGKILL');
  assert.equal(await waitUntil(() => !engine.isRunning && !isAlive(firstPid)), true);

  const second = await engine.ensure();
  const secondPid = engine.pid;
  assert.ok(secondPid && secondPid !== firstPid && isAlive(secondPid));
  assert.notEqual(second.token, first.token);

  // Idle shutdown: engine stops itself once nothing is working or waiting.
  assert.equal(await waitUntil(() => !engine.isRunning && !isAlive(secondPid)), true);
});

test('WorkerEngine child exits promptly when its parent worker is killed with SIGKILL', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-worker-kill9-'));
  const moduleUrl = new URL('./workerEngine.ts', import.meta.url).href;
  const sidecarDir = fileURLToPath(new URL('..', import.meta.url));
  const parentScript = `
    import { WorkerEngine } from ${JSON.stringify(moduleUrl)};
    const engine = new WorkerEngine({
      dataDir: ${JSON.stringify(join(root, 'engine'))},
      idleMs: 60_000,
    });
    await engine.ensure();
    process.stdout.write('ENGINE_PID ' + String(engine.pid) + '\\n');
    setInterval(() => {}, 60_000);
  `;
  const parent = spawn(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', parentScript],
    {
      cwd: sidecarDir,
      env: {
        ...process.env,
        HOME: join(root, 'home'),
        XDG_DATA_HOME: join(root, 'xdg'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let enginePid: number | undefined;
  t.after(async () => {
    try {
      parent.kill('SIGKILL');
    } catch {
      // Already exited.
    }
    if (enginePid && isAlive(enginePid)) {
      try {
        process.kill(enginePid, 'SIGKILL');
      } catch {
        // Already exited.
      }
    }
    await rm(root, { recursive: true, force: true });
  });

  const lines = createInterface({ input: parent.stdout });
  let stderr = '';
  parent.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  for await (const line of lines) {
    const match = /^ENGINE_PID (\d+)$/.exec(line.trim());
    if (match) {
      enginePid = Number(match[1]);
      break;
    }
  }
  lines.close();
  assert.ok(enginePid && isAlive(enginePid), `engine did not report pid; stderr=${stderr}`);

  parent.kill('SIGKILL');
  assert.equal(await waitUntil(() => !isAlive(enginePid)), true, 'engine survived parent SIGKILL');
});
