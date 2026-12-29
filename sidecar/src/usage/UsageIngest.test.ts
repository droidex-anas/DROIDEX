import assert from 'node:assert/strict';
import {
  appendFile,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import { UsageDatabase } from './UsageDatabase.js';
import { UsageIngest } from './UsageIngest.js';

interface Harness {
  directory: string;
  sourceRoot: string;
  databasePath: string;
  database: UsageDatabase;
  ingest: UsageIngest;
}

test('holds a partial JSONL tail until its terminating newline arrives', async (t) => {
  const harness = await createHarness(t);
  const path = join(harness.sourceRoot, 'session.jsonl');
  const line = claudeLine('partial');
  const split = Math.floor(line.length / 2);
  await writeFile(path, line.slice(0, split));

  const partial = await harness.ingest.reconcile();
  assert.equal(partial.insertedEvents, 0);
  assert.equal(partial.deferredFiles, 1, JSON.stringify(partial));
  assert.equal(harness.database.cursor(await realpath(path))?.byteOffset, 0);

  await appendFile(path, `${line.slice(split)}\n`);
  const complete = await harness.ingest.reconcile();
  assert.equal(complete.insertedEvents, 1, JSON.stringify(complete));
  assert.equal(complete.malformedRecords, 0);
  assert.equal(harness.database.snapshot().totals.events, 1);
  assert.equal(
    harness.database.cursor(await realpath(path))?.byteOffset,
    Buffer.byteLength(`${line}\n`),
  );
});

test('rereads a rotated source while unique events prevent double counting', async (t) => {
  const harness = await createHarness(t);
  const path = join(harness.sourceRoot, 'session.jsonl');
  const contents = `${claudeLine('rotation')}\n`;
  await writeFile(path, contents);
  assert.equal((await harness.ingest.reconcile()).insertedEvents, 1);
  const firstCursor = harness.database.cursor(await realpath(path));

  await rename(path, join(harness.sourceRoot, 'session.previous'));
  await writeFile(path, contents);
  const reread = await harness.ingest.reconcile();
  const nextCursor = harness.database.cursor(await realpath(path));

  assert.equal(reread.insertedEvents, 0);
  assert.equal(harness.database.snapshot().totals.events, 1);
  assert.equal(nextCursor?.byteOffset, Buffer.byteLength(contents));
  assert.equal(nextCursor?.revision, (firstCursor?.revision ?? 0) + 1);
  assert.notEqual(nextCursor?.fileIdentity, firstCursor?.fileIdentity);
});

test('moving a Codex session into the archive keeps fallback event identity stable', async (t) => {
  const harness = await createHarness(t);
  const sessions = join(harness.directory, 'sessions');
  const archived = join(harness.directory, 'archived_sessions');
  await mkdir(sessions);
  await mkdir(archived);
  await harness.ingest.close();
  harness.ingest = new UsageIngest({
    database: harness.database,
    roots: [
      { parserName: 'codex', path: sessions },
      { parserName: 'codex', path: archived },
    ],
  });
  const activePath = join(sessions, 'session.jsonl');
  const archivedPath = join(archived, 'session.jsonl');
  await writeFile(
    activePath,
    `${JSON.stringify({
      type: 'session_meta',
      timestamp: '2026-10-14T10:00:00.000Z',
      payload: { id: 'codex-moved-session', cwd: '/fixture/project', model: 'gpt-fixture' },
    })}\n${JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-10-14T10:01:00.000Z',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 100,
            output_tokens: 40,
            cached_input_tokens: 20,
            reasoning_output_tokens: 10,
          },
        },
      },
    })}\n`,
  );
  assert.equal((await harness.ingest.reconcile()).insertedEvents, 1);

  await rename(activePath, archivedPath);
  assert.equal((await harness.ingest.reconcile()).insertedEvents, 0);
  assert.equal(harness.database.snapshot().totals.events, 1);
});

test('compressed Codex rollouts match plain totals and only add unseen events after rotation', async (t) => {
  const plain = await createHarness(t, 'codex');
  const compressed = await createHarness(t, 'codex');
  const rotated = await createHarness(t, 'codex');
  const plainName = 'rollout-2026-10-14.jsonl';
  const compressedName = `${plainName}.zst`;
  const header = codexHeader();
  const prefix = header + codexLine(1);
  const contents = prefix + codexLine(2);
  const archive = zstdCompressSync(contents);
  await writeFile(join(plain.sourceRoot, plainName), contents);
  await writeFile(join(compressed.sourceRoot, compressedName), archive);
  await writeFile(join(compressed.sourceRoot, 'ignored.jsonl.zst'), Buffer.from('invalid'));
  const rotatingFile = join(rotated.sourceRoot, plainName);
  await writeFile(rotatingFile, prefix);

  assert.equal((await plain.ingest.reconcile()).insertedEvents, 2);
  assert.equal((await compressed.ingest.reconcile()).insertedEvents, 2);
  assert.equal((await rotated.ingest.reconcile()).insertedEvents, 1);
  await rm(rotatingFile);
  await writeFile(join(rotated.sourceRoot, compressedName), archive);
  assert.equal((await rotated.ingest.reconcile()).insertedEvents, 1);
  const totals = plain.database.snapshot().totals;
  assert.equal(totals.inputTokens, 200);
  assert.equal(totals.outputTokens, 80);
  assert.deepEqual(compressed.database.snapshot().totals, totals);
  assert.deepEqual(rotated.database.snapshot().totals, totals);
  assert.equal((await compressed.ingest.reconcile()).processedFiles, 0);
  assert.equal((await rotated.ingest.reconcile()).processedFiles, 0);
});

test('a large compressed rollout resumes by record count after restart', async (t) => {
  const harness = await createHarness(t, 'codex');
  const padding = 'x'.repeat(600_000);
  const contents =
    codexHeader() +
    Array.from({ length: 8 }, (_, index) => codexLine(index + 1, padding)).join('') +
    'x'.repeat(2 * 1024 * 1024) +
    '\n' +
    codexLine(9);
  await writeFile(join(harness.sourceRoot, 'rollout-large.jsonl.zst'), zstdCompressSync(contents));

  const first = await harness.ingest.reconcile();
  assert.equal(first.insertedEvents, 6);
  assert.equal(first.deferredFiles, 1);
  await harness.ingest.close();
  harness.database.close();
  harness.database = openDatabase(harness.databasePath);
  harness.ingest = createIngest(harness.database, harness.sourceRoot, 'codex');

  const resumed = await harness.ingest.start();
  assert.equal(resumed.insertedEvents, 3);
  assert.equal(resumed.oversizedRecords, 1);
  assert.equal(harness.database.snapshot().totals.inputTokens, 900);
  assert.equal(harness.database.snapshot().totals.outputTokens, 360);
  assert.equal((await harness.ingest.reconcile()).processedFiles, 0);
});

test('scans only regular JSONL files below an allowlisted root', async (t) => {
  const harness = await createHarness(t);
  const outside = join(harness.directory, 'outside');
  await mkdir(outside);
  await writeFile(join(harness.sourceRoot, 'included.jsonl'), `${claudeLine('included')}\n`);
  await writeFile(join(harness.sourceRoot, 'ignored.txt'), `${claudeLine('wrong-extension')}\n`);
  await writeFile(join(outside, 'outside.jsonl'), `${claudeLine('outside')}\n`);
  await symlink(outside, join(harness.sourceRoot, 'linked-directory'));
  await symlink(join(outside, 'outside.jsonl'), join(harness.sourceRoot, 'linked-file.jsonl'));

  const result = await harness.ingest.reconcile();
  assert.equal(result.insertedEvents, 1);
  assert.equal(harness.database.snapshot().totals.events, 1);
});

test('persists oversized discard state across an ingester restart', async (t) => {
  const harness = await createHarness(t);
  const path = join(harness.sourceRoot, 'poison.jsonl');
  const oversized = 'x'.repeat(4 * 1024 * 1024 + 128);
  const contents = `{malformed}\n${oversized}\n${claudeLine('valid-after-poison')}\n`;
  await writeFile(path, contents);

  const first = await harness.ingest.reconcile();
  const partialCursor = harness.database.cursor(await realpath(path));
  assert.equal(first.malformedRecords, 1);
  assert.equal(first.insertedEvents, 0);
  assert.equal(partialCursor?.discardingOversized, true);
  assert.equal(partialCursor?.byteOffset, 4 * 1024 * 1024);

  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await harness.ingest.close();
  assert.equal(harness.database.snapshot().totals.events, 0);
  harness.database.close();
  harness.database = openDatabase(harness.databasePath);
  harness.ingest = createIngest(harness.database, harness.sourceRoot);
  const completed = await harness.ingest.reconcile();
  const cursor = harness.database.cursor(await realpath(path));

  assert.equal(completed.insertedEvents, 1);
  assert.equal(completed.malformedRecords, 0, 'an oversized suffix must not be parsed as JSON');
  assert.equal(completed.oversizedRecords, 1);
  assert.equal(completed.deferredFiles, 0);
  assert.equal(cursor?.discardingOversized, false);
  assert.equal(cursor?.byteOffset, Buffer.byteLength(contents));
  assert.equal(harness.database.snapshot().totals.events, 1);
});

test('Claude keeps final usage once across streamed blocks, fork copies and restarts', async (t) => {
  const harness = await createHarness(t);
  const path = join(harness.sourceRoot, 'stream.jsonl');
  const first = JSON.parse(claudeLine('stream'));
  first.message.model = 'claude-opus-5-5';
  first.message.usage.output_tokens = 1;
  await writeFile(path, `${JSON.stringify(first)}\n`);
  await harness.ingest.reconcile();
  const final = structuredClone(first);
  final.message.usage.output_tokens = 40;
  await appendFile(path, `${JSON.stringify(final)}\n`);
  await harness.ingest.reconcile();
  await writeFile(
    join(harness.sourceRoot, 'fork.jsonl'),
    `${JSON.stringify({ ...final, sessionId: 'copied-session' })}\n`,
  );
  await harness.ingest.reconcile();
  await harness.ingest.close();
  harness.database.close();
  harness.database = openDatabase(harness.databasePath);
  harness.ingest = createIngest(harness.database, harness.sourceRoot);
  await harness.ingest.start();
  const snapshot = harness.database.snapshot();
  assert.equal(snapshot.totals.events, 1);
  assert.equal(snapshot.lifetimeTokens, 165);
  assert.equal(snapshot.totals.estimatedCostMicrousd, 1229);
  assert.deepEqual(snapshot.harnesses[0], {
    id: 'claude-code',
    name: 'Claude Code',
    sessions: 1,
    turns: 1,
    events: 1,
    tokens: 165,
    tokensComplete: true,
    costMicrousd: 1229,
    costComplete: true,
  });
  assert.equal(snapshot.mostUsedHarness, 'claude-code');
  assert.equal(snapshot.models[0]?.costMicrousd, 1229);
  assert.equal(snapshot.days[0]?.costMicrousd, 1229);
  harness.database.rebuildDaily();
  assert.deepEqual(harness.database.snapshot().totals, snapshot.totals);
});

test('Claude replaces a larger partial with terminal usage and ignores a partial replay after restart', async (t) => {
  const harness = await createHarness(t);
  const path = join(harness.sourceRoot, 'terminal.jsonl');
  const partial = JSON.parse(claudeLine('terminal'));
  partial.message.usage = { input_tokens: 223_806, output_tokens: 0 };
  await writeFile(path, `${JSON.stringify(partial)}\n`);
  await harness.ingest.reconcile();
  const terminal = structuredClone(partial);
  terminal.message.stop_reason = 'tool_use';
  terminal.message.usage = {
    input_tokens: 313,
    output_tokens: 83,
    cache_read_input_tokens: 210_176,
  };
  await appendFile(path, `${JSON.stringify(terminal)}\n`);
  await harness.ingest.reconcile();
  const finalized = harness.database.snapshot().totals;
  assert.equal(finalized.events, 1);
  assert.equal(finalized.inputTokens, 210_489);
  assert.equal(finalized.outputTokens, 83);
  assert.equal(finalized.cacheReadTokens, 210_176);

  await harness.ingest.close();
  harness.database.close();
  harness.database = openDatabase(harness.databasePath);
  harness.ingest = createIngest(harness.database, harness.sourceRoot);
  await appendFile(path, `${JSON.stringify(partial)}\n`);
  await harness.ingest.reconcile();
  assert.deepEqual(harness.database.snapshot().totals, finalized);

  terminal.message.usage.output_tokens = 80;
  await appendFile(path, `${JSON.stringify(terminal)}\n`);
  await harness.ingest.reconcile();
  assert.equal(harness.database.snapshot().totals.outputTokens, 80);
});

test('Copilot requests, Grok turns and logged turns each count once, with their chat and model', async (t) => {
  const harness = await createHarness(t);
  const folder = (name: string) => join(harness.directory, name);
  await harness.ingest.close();
  harness.ingest = new UsageIngest({
    database: harness.database,
    roots: [
      { parserName: 'copilot', path: folder('copilot') },
      { parserName: 'grok', path: folder('grok') },
      { parserName: 'turn-log', path: folder('turns') },
    ],
  });
  for (const path of ['copilot/a', 'grok/b', 'turns'])
    await mkdir(folder(path), { recursive: true });
  const timestamp = '2026-12-27T12:32:48.695Z';
  await writeFile(
    folder('copilot/a/events.jsonl'),
    [
      { type: 'session.start', data: { sessionId: 'a', context: { cwd: '/work' } } },
      { type: 'user.message', id: 'said', timestamp, data: { content: 'hi' } },
      {
        type: 'session.usage_record',
        id: 'request',
        timestamp,
        data: {
          usage: { model: 'mai-code', inputTokens: 100, cacheReadTokens: 40, outputTokens: 5 },
        },
      },
    ]
      .map((record) => `${JSON.stringify(record)}\n`)
      .join(''),
  );
  const turn = (turnId: string) => ({
    turnId,
    endedAt: '2026-12-27T12:32:48.695845+00:00',
    modelUsage: { 'grok-4.7': { inputTokens: 200, cachedReadTokens: 90, outputTokens: 10 } },
  });
  const writeGrok = (...turns: string[]) =>
    writeFile(
      folder('grok/b/usage.json'),
      JSON.stringify({ sessionId: 'b', turns: turns.map(turn) }),
    );
  await writeGrok('one');
  await writeFile(
    folder('turns/antigravity.jsonl'),
    `${JSON.stringify({ id: 'x', at: timestamp, harness: 'antigravity', sessionId: 'c', model: 'gemini', inputTokens: 300, outputTokens: 20 })}\n`,
  );
  assert.equal((await harness.ingest.reconcile()).insertedEvents, 3);
  // Grok writes the whole file again after each turn.
  await writeGrok('one', 'two');
  assert.equal((await harness.ingest.reconcile()).insertedEvents, 1);

  const { harnesses, models } = harness.database.snapshot();
  assert.deepEqual(
    harnesses.map(({ id, tokens, sessions }) => [id, tokens, sessions]),
    [
      ['grok', 420, 1],
      ['antigravity', 320, 1],
      ['copilot', 105, 1],
    ],
  );
  assert.deepEqual(models.map(({ id }) => id).sort(), ['gemini', 'grok-4.7', 'mai-code']);
});

async function createHarness(
  t: TestContext,
  parserName: 'claude-code' | 'codex' = 'claude-code',
): Promise<Harness> {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-usage-ingest-'));
  const sourceRoot = join(directory, 'source');
  const databasePath = join(directory, 'usage.sqlite');
  await mkdir(sourceRoot);
  const database = openDatabase(databasePath);
  const harness = {
    directory,
    sourceRoot,
    databasePath,
    database,
    ingest: createIngest(database, sourceRoot, parserName),
  };
  t.after(async () => {
    await harness.ingest.close();
    harness.database.close();
    await rm(directory, { force: true, recursive: true });
  });
  return harness;
}

function openDatabase(databasePath: string): UsageDatabase {
  return new UsageDatabase({
    databasePath,
    timeZone: 'UTC',
    now: () => Date.parse('2026-10-14T12:00:00Z'),
  });
}

function createIngest(
  database: UsageDatabase,
  sourceRoot: string,
  parserName: 'claude-code' | 'codex' = 'claude-code',
): UsageIngest {
  return new UsageIngest({
    database,
    roots: [{ parserName, path: sourceRoot }],
  });
}

function codexHeader(): string {
  return (
    JSON.stringify({
      type: 'session_meta',
      timestamp: '2026-10-14T10:00:00.000Z',
      payload: { id: 'codex-rollout', model: 'gpt-fixture' },
    }) + '\n'
  );
}

function codexLine(index: number, padding?: string): string {
  return (
    JSON.stringify({
      type: 'event_msg',
      timestamp: Date.UTC(2026, 9, 14, 10, index),
      payload: {
        type: 'token_count',
        padding,
        info: {
          total_token_usage: {
            input_tokens: 100 * index,
            output_tokens: 40 * index,
            cached_input_tokens: 20 * index,
            reasoning_output_tokens: 10 * index,
          },
        },
      },
    }) + '\n'
  );
}

function claudeLine(id: string): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: '2026-10-14T10:00:00.000Z',
    sessionId: `session-${id}`,
    requestId: `request-${id}`,
    message: {
      id: `message-${id}`,
      model: 'claude-fixture',
      usage: {
        input_tokens: 100,
        cache_read_input_tokens: 20,
        cache_creation_input_tokens: 5,
        output_tokens: 40,
      },
    },
  });
}
