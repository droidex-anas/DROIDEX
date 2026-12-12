import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DroidStreamEvent } from '@factory/droid-sdk';
import { ToolConfirmationOutcome } from '@factory/droid-sdk/node';
import { DroidRuntime } from './DroidRuntime.js';
import { DroidProviderSession } from './providers/droid/DroidProviderSession.js';
import { AgentProcessMonitor } from './processes/AgentProcessMonitor.js';

function writeFakeDroid(dir: string, scriptBody: string): string {
  const fakeDroid = join(dir, 'fake-droid.mjs');
  writeFileSync(fakeDroid, `#!${process.execPath}\n${scriptBody}`);
  chmodSync(fakeDroid, 0o755);
  return fakeDroid;
}

test('concurrent non-interactive loads cannot steal ownership or close a live session, and loads wait for pending close', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-concurrent-load-'));
  const logFile = join(dir, 'ops.jsonl');
  const fakeDroid = writeFakeDroid(
    dir,
    `
import { appendFileSync } from 'node:fs';
const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + '\\n');
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    log({ method: 'load', sessionId: req.params.sessionId });
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  if (req.method === 'daemon.rename_session') {
    log({ method: 'rename', sessionId: req.params.sessionId, title: req.params.title });
    reply({ success: true });
    return;
  }
  if (req.method === 'daemon.close_session') {
    log({ method: 'close_start', sessionId: req.params.sessionId });
    setTimeout(() => {
      log({ method: 'close_end', sessionId: req.params.sessionId });
      reply({});
    }, 40);
    return;
  }
  if (req.method === 'daemon.add_user_message') {
    reply({});
    write({
      jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
      method: 'daemon.session_notification',
      params: {
        sessionId: req.params.sessionId,
        notification: { type: 'assistant_text_delta', messageId: 'a', blockIndex: 0, textDelta: 'live-ok' },
      },
    });
    write({
      jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
      method: 'daemon.session_notification',
      params: {
        sessionId: req.params.sessionId,
        notification: { type: 'agent_turn_completed', reason: 'completed', turnId: req.params.messageId, durationMs: 1, turnAssistantMessageCount: 1, tokenUsage: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 } },
      },
    });
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const live = await runtime.loadSession('shared-sess', {
      permissionHandler: () => Promise.resolve(ToolConfirmationOutcome.ProceedOnce),
      askUserHandler: () => Promise.resolve({ cancelled: true, answers: [] }),
    });
    // A concurrent background history load (e.g. rename) overlaps the live session.
    const temp = await runtime.loadSession('shared-sess');
    await temp.renameSession({ title: 'Renamed' });
    await temp.close();

    // Closing the temporary handle must not close the daemon session or take notifications.
    assert.equal(runtime.isProcessAlive(live), true);
    const opsBefore = readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { method: string });
    assert.equal(
      opsBefore.some((op) => op.method === 'close_start'),
      false,
    );

    const events: DroidStreamEvent[] = [];
    for await (const ev of runtime.streamTurn(live, 'hello', { includePartialMessages: true })) {
      events.push(ev);
    }
    assert.equal(
      events.some((ev) => ev.type === 'assistant_text_delta' && ev.text === 'live-ok'),
      true,
    );

    // Closing the last handle starts close_session; a concurrent load waits for it to finish.
    const closing = live.close();
    const reopened = await runtime.loadSession('shared-sess');
    await closing;
    const opsAfter = readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { method: string });
    const closeEndIndex = opsAfter.findIndex((op) => op.method === 'close_end');
    const lastLoadIndex = opsAfter.map((op) => op.method).lastIndexOf('load');
    assert.ok(closeEndIndex >= 0 && lastLoadIndex > closeEndIndex);
    await reopened.close();
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('main prompt streams settle when the daemon hands back, discards, or settles the prompt without running a turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-stream-settle-'));
  const fakeDroid = writeFakeDroid(
    dir,
    `
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  const notify = (sessionId, notification) => write({
    jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
    method: 'daemon.session_notification', params: { sessionId, notification },
  });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.initialize_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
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
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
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

    const discarded = await collect('discard');
    assert.equal(discarded.at(-1)?.type, 'result');

    const deleted = await collect('settled-deleted');
    assert.equal(deleted.at(-1)?.type, 'result');

    const rateLimited = await collect('rate-limited');
    assert.equal(rateLimited.at(-1)?.type, 'result');

    await session.close();
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadSession merges systemPromptAppend into persisted session settings without replacing existing prompt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-resume-prompt-'));
  const home = join(dir, 'home');
  const sessionsDir = join(home, '.factory', 'sessions', 'proj');
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(join(sessionsDir, 'legacy-design.jsonl'), '{"type":"session_start"}\n');
  writeFileSync(join(sessionsDir, 'legacy-design.settings.json'), JSON.stringify({ model: 'm' }));
  writeFileSync(join(sessionsDir, 'project-design.jsonl'), '{"type":"session_start"}\n');
  writeFileSync(
    join(sessionsDir, 'project-design.settings.json'),
    JSON.stringify({
      model: 'm',
      systemPrompt: { type: 'preset', preset: 'droid', append: 'Project lead instructions.' },
    }),
  );
  const fakeDroid = writeFakeDroid(
    dir,
    `
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  reply({});
});
`,
  );

  const previousHome = process.env.HOME;
  const previousDroidPath = process.env.DROID_PATH;
  process.env.HOME = home;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const s1 = await runtime.loadSession('legacy-design', {
      systemPromptAppend: 'Design guidance.',
    });
    await s1.close();
    const legacySettings = JSON.parse(
      readFileSync(join(sessionsDir, 'legacy-design.settings.json'), 'utf8'),
    ) as { systemPrompt?: unknown };
    assert.deepEqual(legacySettings.systemPrompt, {
      type: 'preset',
      preset: 'droid',
      append: 'Design guidance.',
    });

    // Merging onto an existing preset prompt appends without replacing or duplicating.
    const s2 = await runtime.loadSession('project-design', {
      systemPromptAppend: 'Design guidance.',
    });
    await s2.close();
    const s2Again = await runtime.loadSession('project-design', {
      systemPromptAppend: 'Design guidance.',
    });
    await s2Again.close();
    const projectSettings = JSON.parse(
      readFileSync(join(sessionsDir, 'project-design.settings.json'), 'utf8'),
    ) as { systemPrompt?: unknown };
    assert.deepEqual(projectSettings.systemPrompt, {
      type: 'preset',
      preset: 'droid',
      append: 'Project lead instructions.\n\nDesign guidance.',
    });
  } finally {
    await runtime.shutdown();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('final IPC disconnect terminates a still-alive daemon child process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-ipc-disconnect-'));
  const pidFile = join(dir, 'daemon.pid');
  const fakeDroid = writeFakeDroid(
    dir,
    `
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const keepAlive = setInterval(() => {}, 10_000);
process.on('SIGTERM', () => { clearInterval(keepAlive); process.exit(0); });
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.initialize_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    // Drop IPC while staying alive to simulate a broken channel with an orphaned daemon.
    setTimeout(() => process.disconnect(), 20);
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const session = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
    const exited = new Promise<Error>((resolve) => runtime.onProcessExit(session, resolve));
    await exited;
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    await runtime.shutdown();
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    assert.equal(alive, false, 'daemon child should be terminated after final IPC disconnect');
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('session_process_exited fails only the affected session stream and leaves sibling sessions healthy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-worker-exit-'));
  const fakeDroid = writeFakeDroid(
    dir,
    `
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  const notify = (sessionId, notification) => write({
    jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
    method: 'daemon.session_notification', params: { sessionId, notification },
  });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.initialize_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  if (req.method === 'daemon.add_user_message') {
    const { sessionId, text, messageId } = req.params;
    reply({});
    if (text === 'crash-worker') {
      notify(sessionId, { type: 'session_process_exited', message: 'Worker exited with code 137', timestamp: Date.now() });
      return;
    }
    notify(sessionId, { type: 'assistant_text_delta', messageId: 'a', blockIndex: 0, textDelta: 'sibling-ok' });
    notify(sessionId, {
      type: 'agent_turn_completed', reason: 'completed', turnId: messageId, durationMs: 1, turnAssistantMessageCount: 1,
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 },
    });
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const doomed = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
    const sibling = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
    const exitNotice = new Promise<Error>((resolve) => runtime.onProcessExit(doomed, resolve));

    await assert.rejects(async () => {
      for await (const ev of runtime.streamTurn(doomed, 'crash-worker', {
        includePartialMessages: true,
      })) {
        void ev;
      }
    }, /Worker exited with code 137/);
    const exitError = await exitNotice;
    assert.match(exitError.message, /Worker exited with code 137/);
    assert.equal(runtime.isProcessAlive(doomed), false);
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
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DroidProviderSession exposes daemon-tracked background processes via onProcessRootsChanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-bg-roots-'));
  const fakeDroid = writeFakeDroid(
    dir,
    `
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  const notify = (sessionId, notification) => write({
    jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
    method: 'daemon.session_notification', params: { sessionId, notification },
  });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    reply({
      sessionId: req.params.sessionId,
      session: { messages: [] },
      settings: { modelId: 'm', reasoningEffort: 'medium' },
      backgroundProcesses: {
        capturedAtMs: Date.now(),
        processes: [{ id: 'bg-1', pid: 41001, command: 'npm run dev', startedAtMs: Date.now() }],
      },
    });
    return;
  }
  if (req.method === 'daemon.add_user_message') {
    const { sessionId, text, messageId } = req.params;
    reply({});
    if (text === 'spawn-second') {
      notify(sessionId, {
        type: 'background_processes_changed',
        capturedAtMs: Date.now(),
        processes: [
          { id: 'bg-1', pid: 41001, command: 'npm run dev', startedAtMs: Date.now() },
          { id: 'bg-2', pid: 41002, command: 'vite --port 5173', startedAtMs: Date.now() },
        ],
      });
    } else if (text === 'stop-all') {
      notify(sessionId, {
        type: 'background_processes_changed',
        capturedAtMs: Date.now(),
        processes: [],
      });
    }
    notify(sessionId, {
      type: 'agent_turn_completed', reason: 'completed', turnId: messageId, durationMs: 1, turnAssistantMessageCount: 0,
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 },
    });
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const factorySession = await runtime.loadSession('bg-sess');
    const provider = new DroidProviderSession('app-bg', factorySession, runtime, 'off');
    const snapshots: Array<Array<{ pid: number; displayCommand?: string }>> = [];
    const unsubscribe = provider.onProcessRootsChanged((roots) => {
      snapshots.push(
        roots.map((root) => ({
          pid: root.pid,
          ...(root.displayCommand ? { displayCommand: root.displayCommand } : {}),
        })),
      );
    });
    assert.deepEqual(snapshots[0], [{ pid: 41001, displayCommand: 'npm run dev' }]);

    for await (const ev of provider.stream('spawn-second')) {
      void ev;
    }
    assert.deepEqual(snapshots.at(-1), [
      { pid: 41001, displayCommand: 'npm run dev' },
      { pid: 41002, displayCommand: 'vite --port 5173' },
    ]);

    for await (const ev of provider.stream('stop-all')) {
      void ev;
    }
    assert.deepEqual(snapshots.at(-1), []);
    unsubscribe();
    await provider.close();
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('key rotation during startup and post-shutdown calls never leave a live daemon after shutdown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-shutdown-leak-'));
  const pidsFile = join(dir, 'pids.log');
  const fakeDroid = writeFakeDroid(
    dir,
    `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(pidsFile)}, String(process.pid) + '\\n');
const keepAlive = setInterval(() => {}, 10_000);
process.on('SIGTERM', () => { clearInterval(keepAlive); process.exit(0); });
const write = (v) => process.send(JSON.stringify(v));
setTimeout(() => process.send({ type: 'factory.daemon.ready' }), 80);
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('key-1');
  try {
    const starting = runtime.createSession({ cwd: dir, interactionMode: 'auto' });
    runtime.connect('key-2');
    const shuttingDown = runtime.shutdown();
    await assert.rejects(starting);
    await shuttingDown;

    const countBefore = readFileSync(pidsFile, 'utf8').trim().split('\n').filter(Boolean).length;
    await assert.rejects(
      runtime.createSession({ cwd: dir, interactionMode: 'auto' }),
      /shut down/i,
    );
    await assert.rejects(runtime.loadSession('after-shutdown'), /shut down/i);
    const pids = readFileSync(pidsFile, 'utf8').trim().split('\n').filter(Boolean).map(Number);
    assert.equal(pids.length, countBefore);
    for (const pid of pids) {
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      assert.equal(alive, false, `daemon pid ${String(pid)} should not survive shutdown`);
    }
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('failed remote close rejects close and concurrent reopen, and retries close before admitting later loads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-failed-close-'));
  const fakeDroid = writeFakeDroid(
    dir,
    `
let closeAttempts = 0;
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  if (req.method === 'daemon.close_session') {
    closeAttempts += 1;
    setTimeout(() => {
      if (closeAttempts === 1) {
        write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32000, message: 'Worker busy' } });
      } else {
        reply({});
      }
    }, 30);
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const first = await runtime.loadSession('stuck-sess');
    const closing = first.close();
    const concurrentReopen = runtime.loadSession('stuck-sess');
    await assert.rejects(closing, /Worker busy/);
    await assert.rejects(concurrentReopen, /Worker busy/);

    const recovered = await runtime.loadSession('stuck-sess');
    await recovered.close();
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('key rotation does not close a host while loadSession awaits pending close, and Design prompt still merges alongside a background handle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-rotation-resume-'));
  const home = join(dir, 'home');
  const sessionsDir = join(home, '.factory', 'sessions', 'proj');
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(join(sessionsDir, 'rotate-sess.jsonl'), '{"type":"session_start"}\n');
  writeFileSync(join(sessionsDir, 'rotate-sess.settings.json'), JSON.stringify({ model: 'm' }));

  const fakeDroid = writeFakeDroid(
    dir,
    `
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  if (req.method === 'daemon.close_session') {
    setTimeout(() => reply({}), 40);
    return;
  }
  reply({});
});
`,
  );

  const previousHome = process.env.HOME;
  const previousDroidPath = process.env.DROID_PATH;
  process.env.HOME = home;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('key-a');
  try {
    const bg = await runtime.loadSession('rotate-sess');
    const interactive = await runtime.loadSession('rotate-sess', {
      permissionHandler: () => Promise.resolve(ToolConfirmationOutcome.ProceedOnce),
      systemPromptAppend: 'Design guidance.',
    });
    const merged = JSON.parse(
      readFileSync(join(sessionsDir, 'rotate-sess.settings.json'), 'utf8'),
    ) as { systemPrompt?: unknown };
    assert.deepEqual(merged.systemPrompt, {
      type: 'preset',
      preset: 'droid',
      append: 'Design guidance.',
    });
    await bg.close();

    const closing = interactive.close();
    const resuming = runtime.loadSession('rotate-sess');
    runtime.connect('key-b');
    const [reopened] = await Promise.all([resuming, closing]);
    await reopened.close();
  } finally {
    await runtime.shutdown();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('background process outliving an exited daemon session untracks on exit and detached close retries still dispatch kill RPCs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-bg-exit-recover-'));
  const killLog = join(dir, 'kills.jsonl');
  const fakeDroid = writeFakeDroid(
    dir,
    `
import { appendFileSync } from 'node:fs';
let closeCount = 0;
const write = (v) => process.send(JSON.stringify(v));
const notify = (sessionId, notification) => write({
  jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
  method: 'daemon.session_notification', params: { sessionId, notification },
});
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    const pid = req.params.sessionId === 'exit-bg-sess' ? 45001 : 45002;
    const id = req.params.sessionId === 'exit-bg-sess' ? 'bg-outlive' : 'bg-retry';
    reply({
      sessionId: req.params.sessionId,
      session: { messages: [] },
      settings: { modelId: 'm', reasoningEffort: 'medium' },
      backgroundProcesses: { capturedAtMs: 100_000, processes: [{ id, pid, command: 'node dev.js', startedAtMs: 100_000 }] },
    });
    if (req.params.sessionId === 'exit-bg-sess') {
      setTimeout(() => notify('exit-bg-sess', { type: 'session_inactivity', message: 'Session timed out after 300s', timestamp: Date.now(), timeoutSeconds: 300 }), 20);
    }
    return;
  }
  if (req.method === 'daemon.close_session') {
    closeCount += 1;
    if (closeCount === 1) {
      write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32000, message: 'Worker busy' } });
      return;
    }
    reply({});
    return;
  }
  if (req.method === 'daemon.kill_background_process') {
    appendFileSync(${JSON.stringify(killLog)}, JSON.stringify(req.params) + '\\n');
    reply({ killed: true });
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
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
    // 1. Daemon exits via session_inactivity while PID 45001 still runs in the OS table.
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
    assert.ok((await provider.closed) instanceof Error);
    await monitor.scan();
    await monitor.killSession('app-outlive');
    assert.deepEqual(killed, []);
    stopRoots();

    // 2. Failed close_session leaves handle detached but not closed; killBackgroundProcess still sends RPC.
    const retrySess = await runtime.loadSession('retry-bg-sess');
    await assert.rejects(retrySess.close(), /Worker busy/);
    assert.deepEqual(await retrySess.killBackgroundProcess?.('bg-retry'), { killed: true });
    assert.match(readFileSync(killLog, 'utf8'), /"processId":"bg-retry"/);
    await retrySess.close();
  } finally {
    monitor.dispose();
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
