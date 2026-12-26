import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

import { DroidSettingsIngest, droidSettingsRoots } from './DroidSettingsIngest.js';
import { readDroidSettingsDirectoryPage } from './DroidSettingsDirectory.js';
import { ingestDroidSettingsFile } from './DroidSettingsFile.js';
import { UsageDatabase } from './UsageDatabase.js';

test('uses the Factory sessions directory by default', () => {
  assert.deepEqual(droidSettingsRoots('/tmp/droid-home'), [
    resolve('/tmp/droid-home/.factory/sessions'),
  ]);
});

test('drains initial discovery, persists deltas, and rotates known files without hot looping', async (t) => {
  const fixture = await ledgerFixture(t);
  const project = join(fixture.root, 'project');
  const nested = join(project, 'nested');
  await mkdir(project);
  await mkdir(nested);
  const firstPath = join(fixture.root, 'a.settings.json');
  await writeSettings(firstPath, usage(10, 4, 2, 3, 1, 'droid-model'));
  await writeSettings(join(project, 'b.settings.json'), usage(5, 2, 0, 0, 0, 'other-model'));
  const nestedPath = join(nested, 'c.settings.json');
  await writeSettings(nestedPath, usage(1, 1, 0, 0, 0, 'nested-model'));
  const changes = changeLatch();
  const ingest = new DroidSettingsIngest({
    store: fixture.database,
    roots: [fixture.root],
    maxFilesPerReconcile: 2,
    onDirty: changes.notify,
  });
  t.after(() => ingest.close());

  const first = await ingest.reconcile();
  assert.equal(first.backlog, true);
  assert.equal(first.discoveredFiles, 2);
  await drainBacklog(ingest);
  assert.equal(fixture.database.snapshot().lifetimeTokens, 29);

  const knownPage = await ingest.reconcile();
  assert.equal(knownPage.insertedEvents, 0);
  await ingest.reconcile();
  await ingest.reconcile();
  const sourcePath = await realpath(firstPath);
  const beforePrivateChange = fixture.database.usageSourceCursor(sourcePath, 'droid-settings');
  await changes.run(() =>
    writeSettings(firstPath, {
      ...usage(10, 4, 2, 3, 1, 'droid-model'),
      privateNote: 'secret',
    }),
  );
  assert.equal((await ingest.reconcile()).insertedEvents, 0);
  const afterPrivateChange = fixture.database.usageSourceCursor(sourcePath, 'droid-settings');
  assert.equal(
    JSON.parse(afterPrivateChange?.state ?? '{}').contentHash,
    JSON.parse(beforePrivateChange?.state ?? '{}').contentHash,
  );
  assert.doesNotMatch(afterPrivateChange?.state ?? '', /secret/);
  await ingest.reconcile();
  await ingest.reconcile();
  await changes.run(() => writeSettings(firstPath, usage(12, 6, 3, 4, 2, 'droid-model')));
  assert.equal((await ingest.reconcile()).insertedEvents, 1);

  const snapshot = fixture.database.snapshot();
  assert.equal(snapshot.lifetimeTokens, 36);
  assert.deepEqual(
    {
      input: snapshot.totals.inputTokens,
      output: snapshot.totals.outputTokens,
      cacheWrite: snapshot.totals.cacheWriteTokens,
      cacheRead: snapshot.totals.cacheReadTokens,
      reasoning: snapshot.totals.reasoningTokens,
    },
    { input: 25, output: 11, cacheWrite: 3, cacheRead: 4, reasoning: 2 },
  );

  ingest.close();
  await writeSettings(nestedPath, usage(2, 1, 0, 0, 0, 'nested-model'));
  const restarted = new DroidSettingsIngest({
    store: fixture.database,
    roots: [fixture.root],
    maxFilesPerReconcile: 2,
  });
  t.after(() => restarted.close());
  assert.equal((await restarted.reconcile()).backlog, true);
  await drainBacklog(restarted);
  assert.equal(fixture.database.snapshot().lifetimeTokens, 37);
});

test('finishes discovery beyond the per-pass directory limit and reloads its cursor', async (t) => {
  const fixture = await ledgerFixture(t);
  await Promise.all(
    Array.from({ length: 40 }, (_, index) =>
      mkdir(
        join(
          fixture.root,
          `bucket-${String(Math.floor(index / 25))}`,
          `${String(index).padStart(4, '0')}-${'x'.repeat(90)}`,
        ),
        { recursive: true },
      ),
    ),
  );
  const last = join(fixture.root, 'bucket-1', `0039-${'x'.repeat(90)}`, 'last.settings.json');
  await writeSettings(last, usage(1, 1, 0, 0, 0));
  const ingest = new DroidSettingsIngest({ store: fixture.database, roots: [fixture.root] });
  t.after(() => ingest.close());
  let backlog = true;
  for (let pass = 0; pass < 200 && backlog; pass += 1) {
    backlog = (await ingest.reconcile()).backlog;
  }
  assert.equal(backlog, false);
  assert.equal(fixture.database.snapshot().lifetimeTokens, 2);
});

test('preserves known baselines across gaps and accounts for bucket shifts', async (t) => {
  const fixture = await ledgerFixture(t);
  const source = join(fixture.root, 'session.settings.json');
  await writeSettings(source, usage(10, 4, 1, 2, 1));
  const changes = changeLatch();
  const ingest = new DroidSettingsIngest({
    store: fixture.database,
    roots: [fixture.root],
    onDirty: changes.notify,
  });
  t.after(() => ingest.close());
  await ingest.reconcile();

  await changes.run(() =>
    writeSettings(source, {
      model: 'droid-model',
      tokenUsage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 2, thinkingTokens: 1 },
    }),
  );
  assert.equal((await ingest.reconcile()).insertedEvents, 0);
  // An atomic save's new inode is not a new generation.
  await changes.run(async () => {
    const replacement = join(fixture.root, 'replacement.tmp');
    await writeSettings(replacement, usage(12, 4, 1, 2, 1));
    await rename(replacement, source);
  });
  assert.equal((await ingest.reconcile()).insertedEvents, 1);

  await changes.run(() => writeSettings(source, usage(11, 4, 1, 4, 1)));
  assert.equal((await ingest.reconcile()).insertedEvents, 1);
  assert.equal(fixture.database.snapshot().lifetimeTokens, 21);
});

test('ignores lower replacement totals and preserves unknown token categories', async (t) => {
  const fixture = await ledgerFixture(t);
  const source = join(fixture.root, 'session.settings.json');
  await writeSettings(source, {
    ...usage(8, 4, 1, 2, 1, 'model-a'),
    inclusiveTokenUsage: {
      inputTokens: 900_000,
      outputTokens: 900_000,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      thinkingTokens: 0,
    },
  });
  const ingest = new DroidSettingsIngest({ store: fixture.database, roots: [fixture.root] });
  t.after(() => ingest.close());
  await ingest.reconcile();

  const replacement = join(fixture.root, 'replacement.tmp');
  await writeSettings(replacement, usage(3, 2, 1, 1, 1, 'model-b'));
  await rename(replacement, source);
  assert.equal((await ingest.reconcile()).insertedEvents, 0);

  await writeSettings(join(fixture.root, 'partial.settings.json'), {
    model: 'x'.repeat(161),
    tokenUsage: { inputTokens: 5, cacheReadTokens: 3 },
  });
  assert.equal((await ingest.reconcile()).insertedEvents, 1);
  const snapshot = fixture.database.snapshot();
  assert.equal(snapshot.totals.events, 2);
  assert.equal(snapshot.lifetimeTokens, 16);
  assert.equal(snapshot.totals.tokensComplete, false);
  assert.deepEqual(snapshot.models.map((model) => model.name).sort(), ['model-a']);
  assert.equal(snapshot.coverage.inputTokens.known, 1);
  assert.equal(snapshot.coverage.cacheReadTokens.known, 2);
});

test('alternating Droid writers only bill high-water growth and clamp subset deltas', async (t) => {
  const { database, databasePath, root } = await ledgerFixture(t);
  const source = join(root, 'alternating.settings.json');
  const a = usage(22_300_000, 100, 0, 0, 0);
  const b = usage(20_000_000, 90, 0, 0, 0);
  const c = usage(18_000_000, 90, 700_000, 10_000_000, 20);
  const inserted = [];
  for (const snapshot of [a, b, a, c, b, c]) {
    await writeSettings(source, snapshot);
    const result = await ingestDroidSettingsFile(database, root, source, 1_048_576, true);
    inserted.push(result.kind === 'processed' ? result.insertedEvents : result.kind);
  }
  assert.deepEqual(inserted, [1, 0, 0, 1, 0, 0]);
  const raw = new DatabaseSync(databasePath, { readOnly: true });
  t.after(() => raw.close());
  const events = raw
    .prepare(
      `
    SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens
    FROM usage_event ORDER BY id
  `,
    )
    .all()
    .map((row) => Object.values(row));
  assert.deepEqual(events, [
    [22_300_000, 100, 0, 0, 0],
    [6_400_000, 10, 6_400_000, 0, 10],
  ]);
  assert.equal(database.snapshot().totals.inputTokens, 28_700_000);
  assert.equal(database.snapshot().totals.outputTokens, 110);
});

test('Droid byModel bills each model separately and keeps its mode through missing breakdowns', async (t) => {
  const { database, databasePath, root } = await ledgerFixture(t);
  const source = join(root, 'models.settings.json');
  const first = usage(100, 40, 10, 20, 1, 'auto');
  const byModel = {
    'model-a': usage(40, 15, 4, 8, 0).tokenUsage,
    'model-b': usage(60, 25, 6, 12, 1).tokenUsage,
  };
  await writeSettings(source, { ...first, tokenUsage: { ...first.tokenUsage, byModel } });
  assert.deepEqual(await ingestDroidSettingsFile(database, root, source, 1_048_576, true), {
    kind: 'processed',
    discovered: true,
    insertedEvents: 2,
  });
  const sourcePath = await realpath(source);
  const before = database.usageSourceCursor(sourcePath, 'droid-settings');
  await writeSettings(source, usage(150, 50, 20, 30, 2, 'auto'));
  assert.deepEqual(await ingestDroidSettingsFile(database, root, source, 1_048_576, true), {
    kind: 'processed',
    discovered: false,
    insertedEvents: 0,
  });
  assert.notDeepEqual(database.usageSourceCursor(sourcePath, 'droid-settings'), before);
  byModel['model-b'].inputTokens += 10;
  await writeSettings(source, { ...first, tokenUsage: { ...first.tokenUsage, byModel } });
  assert.deepEqual(await ingestDroidSettingsFile(database, root, source, 1_048_576, true), {
    kind: 'processed',
    discovered: false,
    insertedEvents: 1,
  });
  const raw = new DatabaseSync(databasePath, { readOnly: true });
  t.after(() => raw.close());
  assert.deepEqual(
    raw
      .prepare(
        'SELECT s.value AS model, input_tokens, output_tokens FROM usage_event e LEFT JOIN usage_string s ON s.id = e.model ORDER BY e.id',
      )
      .all()
      .map(Object.values),
    [
      ['model-a', 52, 15],
      ['model-b', 78, 26],
      ['model-b', 10, 0],
    ],
  );
});

test('Droid v2 repairs only present overcounted sources and rebuilds totals and models', async (t) => {
  const { database, databasePath, root } = await ledgerFixture(t);
  async function seed(name: string, generation: number, inputs: number[]) {
    const sourcePath = join(root, `${name}.settings.json`);
    const sourceId = 'droid-settings:' + createHash('sha256').update(sourcePath).digest('hex');
    const totals = {
      inputTokens: inputs.at(-1) ?? 0,
      outputTokens: 1,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      reasoningTokens: 0,
    };
    return database.ingestUsageSource({
      expectedCursor: null,
      nextCursor: {
        sourcePath,
        sourceId,
        adapterName: 'droid-settings',
        adapterVersion: 2,
        state: JSON.stringify({
          contentHash: 'a'.repeat(64),
          fileIdentity: '1:1',
          fileSize: 1,
          mtimeMs: 0,
          verifiedAtMs: 0,
          generation,
          rawBaselines: totals,
          totals,
        }),
      },
      reset: false,
      events: inputs.map((inputTokens, index) => ({
        ...totals,
        inputTokens,
        sourceId,
        sessionId: sourceId,
        harnessId: 'droid',
        harnessDisplayName: 'Droid',
        dedupeKey: `${name}:${String(index)}`,
        project: null,
        sessionStartedAtMs: null,
        tsMs: 0,
        model: `old-${name}`,
        serviceTier: null,
        providerCostMicrousd: null,
        estimatedCostMicrousd: null,
        pricingVersion: null,
      })),
    }).cursor;
  }
  const repaired = await seed('repair', 2, [70, 100]);
  const unchanged = await seed('steady', 0, [5]);
  const missing = await seed('missing', 1, [9, 10]);
  await writeSettings(repaired.sourcePath, usage(100, 1, 0, 0, 0, 'repaired-model'));
  const steady = usage(5, 1, 0, 0, 0, 'new-steady');
  await writeSettings(unchanged.sourcePath, {
    ...steady,
    tokenUsage: { ...steady.tokenUsage, byModel: { 'new-steady': steady.tokenUsage } },
  });
  const ingest = new DroidSettingsIngest({ store: database, roots: [root] });
  t.after(() => ingest.close());
  assert.equal((await ingest.reconcile()).insertedEvents, 1);

  assert.equal(
    database.usageSourceCursor(repaired.sourcePath, 'droid-settings')?.adapterVersion,
    3,
  );
  const upgraded = database.usageSourceCursor(unchanged.sourcePath, 'droid-settings');
  assert.equal(upgraded?.adapterVersion, 3);
  assert.equal(JSON.parse(upgraded?.state ?? '{}').mode, 'total');
  assert.deepEqual(database.usageSourceCursor(missing.sourcePath, 'droid-settings'), missing);

  const raw = new DatabaseSync(databasePath, { readOnly: true });
  t.after(() => raw.close());
  assert.deepEqual(
    raw
      .prepare(
        'SELECT s.value AS model, sum(input_tokens) FROM usage_event e LEFT JOIN usage_string s ON s.id = e.model GROUP BY s.value ORDER BY s.value',
      )
      .all()
      .map(Object.values),
    [
      ['old-missing', 19],
      ['old-steady', 5],
      ['repaired-model', 100],
    ],
  );
  assert.deepEqual(
    Object.values(
      raw.prepare('SELECT events, input_tokens, output_tokens FROM usage_totals').get() ?? {},
    ),
    [4, 124, 4],
  );
  assert.deepEqual(
    database
      .snapshot()
      .models.map(({ name }) => name)
      .sort(),
    ['old-missing', 'old-steady', 'repaired-model'],
  );
});

test('bounds file reads and ignores settings symlinks outside the configured root', async (t) => {
  const fixture = await ledgerFixture(t);
  await writeSettings(join(fixture.root, 'valid.settings.json'), usage(1, 1, 0, 0, 0));
  await writeFile(join(fixture.root, 'bad.settings.json'), '{bad-json');
  await writeFile(join(fixture.root, 'large.settings.json'), 'x'.repeat(300));
  const outside = join(fixture.directory, 'outside.settings.json');
  await writeSettings(outside, usage(500, 500, 0, 0, 0));
  await symlink(outside, join(fixture.root, 'linked.settings.json'));

  const ingest = new DroidSettingsIngest({
    store: fixture.database,
    roots: [fixture.root],
    maxFileBytes: 256,
  });
  t.after(() => ingest.close());
  const result = await ingest.reconcile();
  assert.equal(result.processedFiles, 1);
  assert.equal(result.malformedFiles, 1);
  assert.equal(result.oversizedFiles, 1);
  assert.equal(fixture.database.snapshot().lifetimeTokens, 2);
});

test('rejects a discovered directory replaced by an external symlink', async (t) => {
  const fixture = await ledgerFixture(t);
  const nested = join(fixture.root, 'nested');
  const parked = join(fixture.directory, 'parked');
  const outside = join(fixture.directory, 'outside');
  await mkdir(nested);
  await mkdir(outside);
  await writeSettings(join(fixture.root, 'root.settings.json'), usage(1, 1, 0, 0, 0));
  await writeSettings(join(fixture.root, 'second.settings.json'), usage(1, 1, 0, 0, 0));
  await writeSettings(join(outside, 'outside.settings.json'), usage(500, 500, 0, 0, 0));
  const ingest = new DroidSettingsIngest({
    store: fixture.database,
    roots: [fixture.root],
    maxFilesPerReconcile: 2,
  });
  t.after(() => ingest.close());
  assert.equal((await ingest.reconcile()).backlog, true);
  await rename(nested, parked);
  await symlink(outside, nested);
  await drainBacklog(ingest);
  assert.equal(fixture.database.snapshot().lifetimeTokens, 4);
});

test('watcher prioritizes exact changed paths and same basenames remain separate sessions', async (t) => {
  const fixture = await ledgerFixture(t);
  const firstDirectory = join(fixture.root, 'one');
  const secondDirectory = join(fixture.root, 'two');
  await mkdir(firstDirectory);
  await mkdir(secondDirectory);
  const first = join(firstDirectory, 'shared.settings.json');
  await writeSettings(first, usage(1, 1, 0, 0, 0));
  await writeSettings(join(secondDirectory, 'shared.settings.json'), usage(1, 1, 0, 0, 0));
  const changes = changeLatch();
  const ingest = new DroidSettingsIngest({
    store: fixture.database,
    roots: [fixture.root],
    maxFilesPerReconcile: 2,
    onDirty: changes.notify,
  });
  t.after(() => ingest.close());
  await drainBacklog(ingest);
  const snapshot = fixture.database.snapshot();
  assert.equal(snapshot.sessions, 0);
  assert.equal(snapshot.harnesses[0]?.sessions, 2);

  await changes.run(() => writeSettings(first, usage(2, 1, 0, 0, 0)));
  assert.equal((await ingest.reconcile()).insertedEvents, 1);
  assert.equal(fixture.database.snapshot().lifetimeTokens, 5);
});

test('advances past unstable files and backs retries off', async (t) => {
  const fixture = await ledgerFixture(t);
  const unstable = join(fixture.root, 'a.settings.json');
  await writeSettings(unstable, usage(1, 1, 0, 0, 0));
  await writeSettings(join(fixture.root, 'b.settings.json'), usage(2, 2, 0, 0, 0));
  let retries = 0;
  let now = 0;
  const ingest = new DroidSettingsIngest(
    { store: fixture.database, roots: [fixture.root] },
    {
      now: () => now,
      ingestFile: async (store, root, path, maxBytes, forceRead) => {
        if (path.endsWith('/a.settings.json') && retries < 2) {
          retries += 1;
          return { kind: 'retry' };
        }
        return ingestDroidSettingsFile(store, root, path, maxBytes, forceRead);
      },
    },
  );
  t.after(() => ingest.close());

  const first = await ingest.reconcile();
  assert.equal(first.processedFiles, 1);
  assert.equal(first.insertedEvents, 1);
  assert.equal(first.backlog, true);
  const backedOff = await ingest.reconcile();
  assert.equal(backedOff.backlog, false);
  assert.equal(backedOff.insertedEvents, 0);
  now = 1_000;
  assert.equal((await ingest.reconcile()).insertedEvents, 1);
  assert.equal(fixture.database.snapshot().lifetimeTokens, 6);
});

test('streams past large unrelated directories without an entry-count stall', async (t) => {
  const fixture = await ledgerFixture(t);
  for (let start = 0; start < 8_200; start += 200) {
    await Promise.all(
      Array.from({ length: 200 }, (_, offset) =>
        writeFile(join(fixture.root, `noise-${String(start + offset).padStart(5, '0')}`), ''),
      ),
    );
  }
  await writeSettings(join(fixture.root, 'z.settings.json'), usage(1, 1, 0, 0, 0));
  const page = await readDroidSettingsDirectoryPage(
    await realpath(fixture.root),
    '',
    null,
    1,
    null,
  );
  assert.deepEqual(page?.files, ['z.settings.json']);
  assert.equal(page?.moreFiles, false);
});

async function ledgerFixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-droid-settings-'));
  const root = join(directory, 'sessions');
  await mkdir(root);
  const databasePath = join(directory, 'usage.sqlite');
  const database = new UsageDatabase({
    databasePath,
    timeZone: 'UTC',
  });
  t.after(() => {
    database.close();
    return rm(directory, { force: true, recursive: true });
  });
  return { database, databasePath, directory, root: await realpath(root) };
}

function usage(
  inputTokens: number,
  outputTokens: number,
  cacheCreationTokens: number,
  cacheReadTokens: number,
  thinkingTokens: number,
  model = 'droid-model',
) {
  return {
    model,
    tokenUsage: {
      inputTokens,
      outputTokens,
      cacheCreationTokens,
      cacheReadTokens,
      thinkingTokens,
    },
  };
}

async function writeSettings(path: string, value: object): Promise<void> {
  await writeFile(path, JSON.stringify(value));
}

// On macOS, libuv restarts its shared FSEvents stream whenever a directory watcher is added and
// drops events in that window, so an idempotent change is repeated until the watcher sees one.
function changeLatch() {
  let notify: () => void = () => undefined;
  return {
    notify: () => notify(),
    run: async (change: () => Promise<void>) => {
      try {
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const observed = new Promise<void>((resolve) => {
            notify = resolve;
          });
          await change();
          if (await settlesWithin(observed, 1_000)) return;
        }
        throw new Error('Droid settings watcher did not wake.');
      } finally {
        notify = () => undefined;
      }
    },
  };
}

async function drainBacklog(ingest: DroidSettingsIngest): Promise<void> {
  for (let pass = 0; pass < 20; pass += 1) {
    if (!(await ingest.reconcile()).backlog) return;
  }
  throw new Error('Droid settings discovery did not drain.');
}

async function settlesWithin(value: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      value,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
