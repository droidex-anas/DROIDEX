import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DroidStreamEvent } from '@factory/droid-sdk';
import { ToolConfirmationOutcome } from '@factory/droid-sdk/node';
import { DroidRuntime } from './DroidRuntime.js';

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
