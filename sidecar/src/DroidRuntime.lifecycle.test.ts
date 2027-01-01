import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DroidStreamEvent } from '@factory/droid-sdk';
import { ToolConfirmationOutcome } from '@factory/droid-sdk/node';
import { DroidRuntime } from './DroidRuntime.js';
import { DroidProviderSession } from './providers/droid/DroidProviderSession.js';
import { subscribeDroidBackgroundProcesses } from './providers/droid/droidBackgroundProcesses.js';
import { AgentProcessMonitor } from './processes/AgentProcessMonitor.js';

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function withFakeDaemon(
  prefix: string,
  opts: {
    setup?: string;
    onRequest?: string;
    readyDelayMs?: number;
    home?: boolean;
    apiKey?: string;
  },
  run: (ctx: { dir: string; home?: string; runtime: DroidRuntime }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const home = opts.home ? join(dir, 'home') : undefined;
  const fakeDroid = join(dir, 'fake-droid.mjs');
  const readyLine = opts.readyDelayMs
    ? `setTimeout(() => process.send({ type: 'factory.daemon.ready' }), ${String(opts.readyDelayMs)});`
    : `process.send({ type: 'factory.daemon.ready' });`;
  const script = `#!${process.execPath}
${opts.setup ?? ''}
const write = (v) => process.send(JSON.stringify(v));
const notify = (sessionId, notification) => write({
  jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
  method: 'daemon.session_notification', params: { sessionId, notification },
});
${readyLine}
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  const fail = (code, message) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code, message } });
  ${opts.onRequest ?? ''}
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') { fail(-32601, 'Method not found'); return; }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.rename_session') { reply({ success: true }); return; }
  if (req.method === 'daemon.initialize_session' || req.method === 'daemon.load_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  reply({});
});
`;
  writeFileSync(fakeDroid, script);
  chmodSync(fakeDroid, 0o755);

  const prevDroidPath = process.env.DROID_PATH;
  const prevHome = process.env.HOME;
  process.env.DROID_PATH = fakeDroid;
  if (home) process.env.HOME = home;
  const runtime = new DroidRuntime(opts.apiKey ?? 'test-api-key');
  try {
    await run({ dir, home, runtime });
  } finally {
    await runtime.shutdown();
    if (prevDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = prevDroidPath;
    if (home) {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

test('ordinary sessions share a daemon while workers keep their reserved port environment', async () => {
  await withFakeDaemon(
    'droid-worker-environment-',
    {
      setup: `import { appendFileSync } from 'node:fs';`,
      onRequest: `
        if (req.method === 'daemon.initialize_session' || req.method === 'daemon.load_session') {
          appendFileSync(process.env.TEST_LOG, JSON.stringify({
            pid: process.pid, ports: process.env.DROIDEX_PORT_RANGE ?? null,
          }) + '\\n');
        }
      `,
    },
    async ({ dir, runtime }) => {
      const log = join(dir, 'environment.jsonl');
      const previousLog = process.env.TEST_LOG;
      process.env.TEST_LOG = log;
      try {
        const first = await runtime.createSession({
          cwd: dir,
          interactionMode: 'auto',
          extraEnv: { DROIDEX_OUTPUTS: join(dir, 'first-outputs') },
        });
        const workerEnv = { DROIDEX_PORT_RANGE: '4100-4109' };
        const worker = await runtime.createSession({
          cwd: dir,
          interactionMode: 'auto',
          extraEnv: workerEnv,
        });
        const second = await runtime.createSession({
          cwd: dir,
          interactionMode: 'auto',
          extraEnv: { DROIDEX_OUTPUTS: join(dir, 'second-outputs') },
        });
        await worker.close();
        const resumed = await runtime.loadSession(worker.sessionId, { extraEnv: workerEnv });

        const [firstDaemon, workerDaemon, secondDaemon, resumedDaemon] = readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { pid: number; ports: string | null });
        assert.deepEqual(secondDaemon, firstDaemon);
        assert.equal(firstDaemon.ports, null);
        assert.equal(workerDaemon.ports, '4100-4109');
        assert.equal(resumedDaemon.ports, workerDaemon.ports);
        assert.notEqual(workerDaemon.pid, firstDaemon.pid);
        assert.notEqual(resumedDaemon.pid, workerDaemon.pid);
        await Promise.all([first.close(), second.close(), resumed.close()]);
      } finally {
        if (previousLog === undefined) delete process.env.TEST_LOG;
        else process.env.TEST_LOG = previousLog;
      }
    },
  );
});

test('concurrent non-interactive loads cannot steal ownership, and loads wait for pending close', async () => {
  await withFakeDaemon(
    'droid-concurrent-load-',
    {
      setup: `import { appendFileSync } from 'node:fs';`,
      onRequest: `
        const log = (entry) => appendFileSync(process.env.TEST_LOG, JSON.stringify(entry) + '\\n');
        if (req.method === 'daemon.load_session') {
          log({ method: 'load', sessionId: req.params.sessionId });
        } else if (req.method === 'daemon.close_session') {
          log({ method: 'close_start', sessionId: req.params.sessionId });
          setTimeout(() => { log({ method: 'close_end', sessionId: req.params.sessionId }); reply({}); }, 35);
          return;
        } else if (req.method === 'daemon.add_user_message') {
          reply({});
          notify(req.params.sessionId, { type: 'assistant_text_delta', messageId: 'a', blockIndex: 0, textDelta: 'live-ok' });
          notify(req.params.sessionId, { type: 'agent_turn_completed', reason: 'completed', turnId: req.params.messageId, durationMs: 1, turnAssistantMessageCount: 1, tokenUsage: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 } });
          return;
        }
      `,
    },
    async ({ dir, runtime }) => {
      const logFile = join(dir, 'ops.jsonl');
      process.env.TEST_LOG = logFile;
      try {
        const live = await runtime.loadSession('shared-sess', {
          permissionHandler: () => Promise.resolve(ToolConfirmationOutcome.ProceedOnce),
          askUserHandler: () => Promise.resolve({ cancelled: true, answers: [] }),
        });
        const temp = await runtime.loadSession('shared-sess');
        await temp.renameSession({ title: 'Renamed' });
        await temp.close();

        assert.equal(runtime.isProcessAlive(live), true);
        const readOps = () =>
          readFileSync(logFile, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as { method: string });
        assert.equal(
          readOps().some((op) => op.method === 'close_start'),
          false,
        );

        const events: DroidStreamEvent[] = [];
        for await (const ev of runtime.streamTurn(live, 'hello', {
          includePartialMessages: true,
        })) {
          events.push(ev);
        }
        assert.equal(
          events.some((ev) => ev.type === 'assistant_text_delta' && ev.text === 'live-ok'),
          true,
        );

        const closing = live.close();
        const reopened = await runtime.loadSession('shared-sess');
        await closing;
        const ops = readOps();
        const closeEnd = ops.findIndex((op) => op.method === 'close_end');
        const lastLoad = ops.map((op) => op.method).lastIndexOf('load');
        assert.ok(closeEnd >= 0 && lastLoad > closeEnd);
        await reopened.close();
      } finally {
        delete process.env.TEST_LOG;
      }
    },
  );
});

test('main prompt streams settle when the daemon hands back, discards, deletes, or rate-limits a prompt', async () => {
  await withFakeDaemon(
    'droid-stream-settle-',
    {
      onRequest: `
        if (req.method === 'daemon.add_user_message') {
          const { sessionId, text, messageId } = req.params;
          reply({});
          if (text === 'hand-back') {
            notify(sessionId, { type: 'queued_message_handed_back', requestId: messageId, text, message: 'Quota reached' });
          } else if (text === 'discard') {
            notify(sessionId, { type: 'queued_messages_discarded', drainedRequestIds: [messageId], text });
          } else if (text === 'settled-deleted') {
            notify(sessionId, { type: 'user_message_settled', requestId: messageId, turnId: messageId, cause: 'deleted' });
          } else if (text === 'rate-limited') {
            notify(sessionId, { type: 'agent_turn_completed', turnId: messageId, reason: 'model_rate_limited', durationMs: 1, turnAssistantMessageCount: 0, tokenUsage: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 } });
          }
          return;
        }
      `,
    },
    async ({ dir, runtime }) => {
      const session = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
      const collect = async (prompt: string) => {
        const events: DroidStreamEvent[] = [];
        for await (const ev of runtime.streamTurn(session, prompt, {
          includePartialMessages: true,
        })) {
          events.push(ev);
        }
        return events;
      };

      const handedBack = await collect('hand-back');
      assert.ok(handedBack.some((e) => e.type === 'error' && e.message === 'Quota reached'));
      assert.equal(handedBack.at(-1)?.type, 'result');
      assert.equal((await collect('discard')).at(-1)?.type, 'result');
      assert.equal((await collect('settled-deleted')).at(-1)?.type, 'result');
      assert.equal((await collect('rate-limited')).at(-1)?.type, 'result');
      await session.close();
    },
  );
});

test('loadSession merges systemPromptAppend without replacing existing prompt and preserves 0600 permissions', async () => {
  await withFakeDaemon('droid-resume-prompt-', { home: true }, async ({ home, runtime }) => {
    const sessionsDir = join(home!, '.factory', 'sessions', 'proj');
    mkdirSync(sessionsDir, { recursive: true });
    const legacyPath = join(sessionsDir, 'legacy-design.settings.json');
    writeFileSync(join(sessionsDir, 'legacy-design.jsonl'), '{"type":"session_start"}\n');
    writeFileSync(legacyPath, JSON.stringify({ model: 'm' }), { mode: 0o600 });
    chmodSync(legacyPath, 0o600);
    writeFileSync(join(sessionsDir, 'project-design.jsonl'), '{"type":"session_start"}\n');
    writeFileSync(
      join(sessionsDir, 'project-design.settings.json'),
      JSON.stringify({
        model: 'm',
        systemPrompt: { type: 'preset', preset: 'droid', append: 'Project lead instructions.' },
      }),
    );

    // Merging works even while a background handle already holds the session open,
    // and keeps restricted settings permissions intact.
    const bg = await runtime.loadSession('legacy-design');
    const s1 = await runtime.loadSession('legacy-design', {
      permissionHandler: () => Promise.resolve(ToolConfirmationOutcome.ProceedOnce),
      systemPromptAppend: 'Design guidance.',
    });
    await bg.close();
    await s1.close();
    assert.equal(lstatSync(legacyPath).mode & 0o777, 0o600);
    assert.deepEqual(
      (JSON.parse(readFileSync(legacyPath, 'utf8')) as { systemPrompt?: unknown }).systemPrompt,
      { type: 'preset', preset: 'droid', append: 'Design guidance.' },
    );

    // Merging onto an existing preset appends once without duplicating on repeat loads.
    for (let i = 0; i < 2; i += 1) {
      const s2 = await runtime.loadSession('project-design', {
        systemPromptAppend: 'Design guidance.',
      });
      await s2.close();
    }
    assert.deepEqual(
      (
        JSON.parse(readFileSync(join(sessionsDir, 'project-design.settings.json'), 'utf8')) as {
          systemPrompt?: unknown;
        }
      ).systemPrompt,
      {
        type: 'preset',
        preset: 'droid',
        append: 'Project lead instructions.\n\nDesign guidance.',
      },
    );
  });
});

test('final IPC disconnect terminates a still-alive daemon child process', async () => {
  await withFakeDaemon(
    'droid-ipc-disconnect-',
    {
      setup: `
        import { writeFileSync } from 'node:fs';
        const keepAlive = setInterval(() => {}, 10_000);
        process.on('SIGTERM', () => { clearInterval(keepAlive); process.exit(0); });
      `,
      onRequest: `
        if (req.method === 'daemon.initialize_session') {
          writeFileSync(process.env.TEST_PID, String(process.pid));
          reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
          setTimeout(() => process.disconnect(), 20);
          return;
        }
      `,
    },
    async ({ dir, runtime }) => {
      const pidFile = join(dir, 'daemon.pid');
      process.env.TEST_PID = pidFile;
      try {
        const session = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
        await new Promise<Error>((resolve) => runtime.onProcessExit(session, resolve));
        const pid = Number(readFileSync(pidFile, 'utf8').trim());
        await runtime.shutdown();
        assert.equal(isPidAlive(pid), false, 'daemon child should be terminated after IPC drop');
      } finally {
        delete process.env.TEST_PID;
      }
    },
  );
});

test('session exit notifications fail only the affected session and leave sibling sessions healthy', async () => {
  await withFakeDaemon(
    'droid-worker-exit-',
    {
      onRequest: `
        if (req.method === 'daemon.add_user_message') {
          const { sessionId, text, messageId } = req.params;
          reply({});
          if (text === 'crash-worker') {
            notify(sessionId, { type: 'session_process_exited', message: 'Worker exited with code 137', timestamp: Date.now() });
            return;
          }
          if (text === 'close-remote') {
            notify(sessionId, { type: 'session_closed', timestamp: Date.now() });
            return;
          }
          if (text === 'idle-timeout') {
            notify(sessionId, { type: 'session_inactivity', message: 'Session cleaned up after inactivity', timestamp: Date.now(), timeoutSeconds: 300 });
            return;
          }
          notify(sessionId, { type: 'assistant_text_delta', messageId: 'a', blockIndex: 0, textDelta: 'sibling-ok' });
          notify(sessionId, { type: 'agent_turn_completed', reason: 'completed', turnId: messageId, durationMs: 1, turnAssistantMessageCount: 1, tokenUsage: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 } });
          return;
        }
      `,
    },
    async ({ dir, runtime }) => {
      const doomed = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
      const closed = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
      const timedOut = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
      const sibling = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
      const waitExit = (session: typeof doomed) =>
        new Promise<{ error: Error; cleanExit?: boolean }>((resolve) =>
          runtime.onProcessExit(session, (error, cleanExit) => resolve({ error, cleanExit })),
        );
      const doomedExit = waitExit(doomed);
      const closedExit = waitExit(closed);
      const timedOutExit = waitExit(timedOut);

      await assert.rejects(async () => {
        for await (const ev of runtime.streamTurn(doomed, 'crash-worker', {
          includePartialMessages: true,
        })) {
          void ev;
        }
      }, /Worker exited with code 137/);
      const doomedResult = await doomedExit;
      assert.match(doomedResult.error.message, /Worker exited with code 137/);
      assert.equal(doomedResult.cleanExit, false);
      assert.equal(runtime.isProcessAlive(doomed), false);

      await assert.rejects(async () => {
        for await (const ev of runtime.streamTurn(closed, 'close-remote', {
          includePartialMessages: true,
        })) {
          void ev;
        }
      }, /Droid session closed/);
      const closedResult = await closedExit;
      assert.match(closedResult.error.message, /Droid session closed/);
      assert.equal(closedResult.cleanExit, false);
      assert.equal(runtime.isProcessAlive(closed), false);

      await assert.rejects(async () => {
        for await (const ev of runtime.streamTurn(timedOut, 'idle-timeout', {
          includePartialMessages: true,
        })) {
          void ev;
        }
      }, /Session cleaned up after inactivity/);
      const timedOutResult = await timedOutExit;
      assert.match(timedOutResult.error.message, /Session cleaned up after inactivity/);
      assert.equal(timedOutResult.cleanExit, true);
      assert.equal(runtime.isProcessAlive(timedOut), false);

      assert.equal(runtime.isProcessAlive(sibling), true);
      const siblingEvents: DroidStreamEvent[] = [];
      for await (const ev of runtime.streamTurn(sibling, 'still-alive', {
        includePartialMessages: true,
      })) {
        siblingEvents.push(ev);
      }
      assert.equal(
        siblingEvents.some((ev) => ev.type === 'assistant_text_delta' && ev.text === 'sibling-ok'),
        true,
      );
      await sibling.close();
    },
  );
});

test('key rotation during startup or close and post-shutdown calls never leak a daemon', async () => {
  await withFakeDaemon(
    'droid-rotation-shutdown-',
    {
      apiKey: 'key-1',
      readyDelayMs: 50,
      setup: `
        import { appendFileSync } from 'node:fs';
        const keepAlive = setInterval(() => {}, 10_000);
        process.on('SIGTERM', () => { clearInterval(keepAlive); process.exit(0); });
      `,
      onRequest: `
        if (req.method === 'daemon.authenticate') {
          appendFileSync(process.env.TEST_PIDS, String(process.pid) + '\\n');
        } else if (req.method === 'daemon.close_session') {
          setTimeout(() => reply({}), 35);
          return;
        }
      `,
    },
    async ({ dir, runtime }) => {
      const pidsFile = join(dir, 'pids.log');
      process.env.TEST_PIDS = pidsFile;
      try {
        // Rotating keys while loadSession waits for pending close keeps the in-flight host alive.
        const first = await runtime.loadSession('rotate-sess');
        const closing = first.close();
        const resuming = runtime.loadSession('rotate-sess');
        runtime.connect('key-2');
        const [reopened] = await Promise.all([resuming, closing]);
        await reopened.close();

        // Rotating keys during startup followed by shutdown rejects pending and future calls without leaking PIDs.
        const starting = runtime.createSession({ cwd: dir, interactionMode: 'auto' });
        runtime.connect('key-3');
        const shuttingDown = runtime.shutdown();
        await assert.rejects(starting);
        await shuttingDown;

        const pidsBefore = readFileSync(pidsFile, 'utf8').trim().split('\n').filter(Boolean);
        await assert.rejects(
          runtime.createSession({ cwd: dir, interactionMode: 'auto' }),
          /shut down/i,
        );
        await assert.rejects(runtime.loadSession('after-shutdown'), /shut down/i);
        const pidsAfter = readFileSync(pidsFile, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(Number);
        assert.equal(pidsAfter.length, pidsBefore.length);
        for (const pid of pidsAfter) {
          assert.equal(isPidAlive(pid), false, `daemon pid ${String(pid)} should not survive`);
        }
      } finally {
        delete process.env.TEST_PIDS;
      }
    },
  );
});

test('failed remote close rejects concurrent reopen and retries close before admitting later loads', async () => {
  await withFakeDaemon(
    'droid-failed-close-',
    {
      setup: `let closeAttempts = 0;`,
      onRequest: `
        if (req.method === 'daemon.close_session') {
          closeAttempts += 1;
          setTimeout(() => {
            if (closeAttempts === 1) fail(-32000, 'Worker busy');
            else reply({});
          }, 25);
          return;
        }
      `,
    },
    async ({ runtime }) => {
      const first = await runtime.loadSession('stuck-sess');
      const closing = first.close();
      const concurrentReopen = runtime.loadSession('stuck-sess');
      await assert.rejects(closing, /Worker busy/);
      await assert.rejects(concurrentReopen, /Worker busy/);

      const recovered = await runtime.loadSession('stuck-sess');
      await recovered.close();
    },
  );
});

test('daemon background processes track pre-resolve updates, untrack on exit, and still dispatch kill RPCs across close retries', async () => {
  await withFakeDaemon(
    'droid-bg-lifecycle-',
    {
      setup: `
        import { appendFileSync } from 'node:fs';
        let closeCount = 0;
      `,
      onRequest: `
        if (req.method === 'daemon.load_session') {
          const sid = req.params.sessionId;
          if (sid === 'race-bg-sess') {
            notify(sid, {
              type: 'background_processes_changed',
              capturedAtMs: 200_000,
              processes: [{ id: 'bg-live', pid: 63001, command: 'npm run dev', startedAtMs: 199_900 }],
            });
            setTimeout(() => reply({
              sessionId: sid,
              session: { messages: [] },
              settings: { modelId: 'm', reasoningEffort: 'medium' },
              backgroundProcesses: { capturedAtMs: 100_000, processes: [] },
            }), 15);
            return;
          }
          const pid = sid === 'exit-bg-sess' ? 45001 : 45002;
          const id = sid === 'exit-bg-sess' ? 'bg-outlive' : 'bg-retry';
          reply({
            sessionId: sid,
            session: { messages: [] },
            settings: { modelId: 'm', reasoningEffort: 'medium' },
            backgroundProcesses: { capturedAtMs: 100_000, processes: [{ id, pid, command: 'node dev.js', startedAtMs: 100_000 }] },
          });
          if (sid === 'exit-bg-sess') {
            setTimeout(() => notify(sid, { type: 'session_inactivity', message: 'Session timed out after 300s', timestamp: Date.now(), timeoutSeconds: 300 }), 20);
          }
          return;
        }
        if (req.method === 'daemon.close_session') {
          if (req.params.sessionId === 'retry-bg-sess') {
            closeCount += 1;
            if (closeCount === 1) { fail(-32000, 'Worker busy'); return; }
          }
          reply({});
          return;
        }
        if (req.method === 'daemon.kill_background_process') {
          appendFileSync(process.env.TEST_KILLS, JSON.stringify(req.params) + '\\n');
          reply({ killed: true });
          return;
        }
      `,
    },
    async ({ dir, runtime }) => {
      const killLog = join(dir, 'kills.jsonl');
      process.env.TEST_KILLS = killLog;
      const killed: Array<[number, 'SIGTERM' | 'SIGKILL']> = [];
      const monitor = new AgentProcessMonitor({
        listProcesses: () =>
          Promise.resolve([{ pid: 45001, ppid: 1, startedAt: 100_000, command: 'node dev.js' }]),
        listWorkingDirectories: () => Promise.resolve(new Map()),
        listListeningPorts: () => Promise.resolve(new Map()),
        kill: (pid, signal) => {
          killed.push([pid, signal]);
        },
        emit: () => undefined,
        schedule: () => ({ cancel: () => undefined }),
        scheduleKillPoll: (cb) => {
          queueMicrotask(cb);
          return { cancel: () => undefined };
        },
        now: () => 100_500,
      });
      try {
        // 1. Pre-resolve background_processes_changed notification beats an older load response.
        const raceSession = await runtime.loadSession('race-bg-sess');
        let racePids: number[] = [];
        const stopRace = subscribeDroidBackgroundProcesses(raceSession, (roots) => {
          racePids = roots.map((r) => r.pid);
        });
        assert.deepEqual(racePids, [63001]);
        stopRace();
        await raceSession.close();

        // 2. Daemon exit via session_inactivity closes silently and untracks an outliving background PID without raw kills.
        const exited = await runtime.loadSession('exit-bg-sess');
        const provider = new DroidProviderSession('app-outlive', exited, runtime, 'off');
        const tracked = new Set<number>();
        const stopRoots = provider.onProcessRootsChanged((roots) => {
          const next = new Set(roots.map((r) => r.pid));
          for (const pid of tracked) {
            if (!next.has(pid)) {
              monitor.untrack(pid, 'app-outlive');
              tracked.delete(pid);
            }
          }
          for (const r of roots) {
            tracked.add(r.pid);
            monitor.track('app-outlive', r.pid, () => r.isAlive(), {
              kind: 'work',
              displayCommand: r.displayCommand,
              startedAt: r.startedAt,
              terminate: r.terminate,
            });
          }
        });
        await monitor.scan();
        assert.equal(await provider.closed, undefined);
        assert.equal(provider.isClosed, true);
        await monitor.scan();
        await monitor.killSession('app-outlive');
        assert.deepEqual(killed, []);
        stopRoots();

        // 3. Failed close_session leaves handle detached for retry while killBackgroundProcess still works.
        const retrySess = await runtime.loadSession('retry-bg-sess');
        await assert.rejects(retrySess.close(), /Worker busy/);
        assert.deepEqual(await retrySess.killBackgroundProcess?.('bg-retry'), { killed: true });
        assert.match(readFileSync(killLog, 'utf8'), /"processId":"bg-retry"/);
        await retrySess.close();
      } finally {
        monitor.dispose();
        delete process.env.TEST_KILLS;
      }
    },
  );
});

test('a fenced Bot session opens only in its own untrusted folder, on a checked Droid', async () => {
  await withFakeDaemon(
    'droid-fence-',
    {
      home: true,
      setup: `if (process.argv.includes('--version')) { console.log(process.env.FAKE_DROID_VERSION); process.exit(0); }`,
      onRequest: `if (req.method === 'daemon.check_folder_trust') { reply({ isTrusted: req.params.path.endsWith('trusted'), trustRootPath: req.params.path, promptRequired: true }); return; }`,
    },
    async ({ dir, home, runtime }) => {
      const repo = join(dir, 'repo');
      const trusted = join(dir, 'trusted');
      mkdirSync(repo);
      mkdirSync(trusted);
      const sessions = join(home!, '.factory', 'sessions', 'proj');
      mkdirSync(sessions, { recursive: true });
      writeFileSync(
        join(sessions, 'native.jsonl'),
        `${JSON.stringify({ type: 'session_start', cwd: repo })}\n`,
      );
      const extraEnv = { FACTORY_REQUIRE_FOLDER_TRUST: '1' };
      const open = (cwd: string) =>
        runtime.createSession({ cwd, interactionMode: 'auto', extraEnv, fencedFolder: cwd });
      process.env.FAKE_DROID_VERSION = 'droid 1.38.0';

      await (await open(repo)).close();
      await assert.rejects(open(trusted), /Droid trusts .*trusted/);
      // A load is checked against the folder Droid's own transcript reopens.
      await (await runtime.loadSession('native', { extraEnv, fencedFolder: repo })).close();
      for (const [id, folder] of [
        ['native', trusted],
        ['missing', repo],
      ] as const)
        await assert.rejects(
          runtime.loadSession(id, { extraEnv, fencedFolder: folder }),
          /Droid would not open this Bot chat/,
        );

      // A Droid older than the one the fence was checked on never starts, nor does one that does not say.
      for (const [version, refusal] of [
        ['droid 1.37.9', /needs Droid 1\.38\.0 or later/],
        ['', /could not check which version/],
      ] as const) {
        process.env.FAKE_DROID_VERSION = version;
        await assert.rejects(
          runtime.createSession({
            cwd: repo,
            interactionMode: 'auto',
            extraEnv: { ...extraEnv, FACTORY_HOME_OVERRIDE: dir },
            fencedFolder: repo,
          }),
          refusal,
        );
      }
      delete process.env.FAKE_DROID_VERSION;
    },
  );
});
