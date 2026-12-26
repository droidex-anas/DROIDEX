import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import fs, { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { canvasDir } from '../droidexPaths.js';
import { pinScratchProfile } from '../testing/canvasStorageSupport.js';
import { deferred } from '../testing/deferred.js';
import { CanvasCommandError } from './canvasError.js';
import { CompilerWorker } from './compiler.js';
import { buildDocument, type DocumentPart } from './buildDocument.js';
import { kitModes } from './designSystemDocument.js';
import type { SavedBy } from '@droidex/protocol';
import {
  DESIGN_SYSTEM_LIMITS,
  designSystemSchema,
  listDesignSystems,
  readDesignSystem,
  saveDesignSystem,
  setDesignSystemDeleted,
  type DesignSystem,
} from './designSystems.js';
import { CANVAS_LIMITS } from './schema.js';
import { DROIDEX_KIT } from './presets/droidexKit.js';

pinScratchProfile();

const KITS = [designSystemSchema.parse(DROIDEX_KIT)];

test('built-in versions are exact snapshots that callers cannot mutate', async () => {
  for (const kit of KITS) {
    const ref = { id: kit.id, version: kit.version, mode: 'light' as const };
    const system = await readDesignSystem(ref);
    assert.deepEqual(system, kit);
    system.sections.length = 0;
    system.files['index.tsx'] = '';
    system.examples['cover.tsx'] = '';
    system.name = 'Changed';
    assert.deepEqual(await readDesignSystem(ref), kit);
    await assert.rejects(save({ ...kit, version: kit.version + 1 }), {
      code: 'preset_read_only',
    });
    // The same validation used for custom versions applies to complete kit files.
    await save({ ...kit, id: 'validated-' + kit.id, version: 1 });
  }
});

test('a saved version answers a lost-response retry only for the original mutation and content', async () => {
  const kit = userKit('retry-kit');
  const mutationId = 'save-retry-kit';
  const first = await save(kit, { mutationId });

  assert.deepEqual(await save(kit, { mutationId }), first);
  await assert.rejects(save({ ...kit, name: 'Different' }, { mutationId }), {
    code: 'revision_conflict',
  });
  await assert.rejects(save(kit, { mutationId: 'other-save' }), {
    code: 'revision_conflict',
  });
  assert.deepEqual(await readDesignSystem(first), kit);
});

test(
  'a save retry refuses a failed directory sync and flushes the whole chain after recovery',
  { skip: process.platform === 'win32' },
  async (t) => {
    const kit = userKit('failed-sync-kit');
    const mutationId = 'save-failed-sync-kit';
    const root = canvasDir();
    const directory = join(root, 'design-systems', kit.id);
    const directories = [dirname(root), root, join(root, 'design-systems'), directory];
    const syncs: string[] = [];
    let failing = true;
    t.mock.method(console, 'error', () => undefined);
    observeDirectorySync(t, (path) => {
      syncs.push(path);
      if (path === directory && failing)
        throw Object.assign(new Error('Injected directory sync failure'), { code: 'EIO' });
    });

    await assert.rejects(save(kit, { mutationId }), { code: 'storage_failed' });
    assert.deepEqual(await readDesignSystem({ id: kit.id, version: 1, mode: 'light' }), kit);
    syncs.length = 0;
    await assert.rejects(save(kit, { mutationId }), { code: 'storage_failed' });
    assert.deepEqual(syncs, directories);

    failing = false;
    syncs.length = 0;
    const receipt = await save(kit, { mutationId });
    assert.deepEqual(receipt, { id: kit.id, version: 1, mode: 'light' });
    assert.deepEqual(syncs, directories);
    assert.deepEqual(await readDesignSystem(receipt), kit);
    assert.deepEqual(await readdir(directory), ['1.json']);
  },
);

test(
  'an overlapping save retry waits for directory durability and returns the same single version',
  { skip: process.platform === 'win32' },
  async (t) => {
    const kit = userKit('pending-sync-kit');
    const mutationId = 'save-pending-sync-kit';
    const directory = join(canvasDir(), 'design-systems', kit.id);
    const firstSync = deferred();
    const retrySync = deferred();
    const release = deferred();
    let syncCount = 0;
    let receiptCount = 0;
    observeDirectorySync(t, async (path) => {
      if (path !== directory) return;
      syncCount += 1;
      if (syncCount === 1) firstSync.resolve();
      else retrySync.resolve();
      await release.promise;
    });
    const first = save(kit, { mutationId }).then((receipt) => {
      receiptCount += 1;
      return receipt;
    });
    await firstSync.promise;
    const retry = save(kit, { mutationId }).then((receipt) => {
      receiptCount += 1;
      return receipt;
    });

    try {
      assert.equal(
        await Promise.race([
          retrySync.promise.then(() => 'flushing'),
          retry.then(() => 'acknowledged'),
        ]),
        'flushing',
        'a readable version is not yet a durable receipt',
      );
      assert.equal(receiptCount, 0);
      release.resolve();
      const receipt = { id: kit.id, version: 1, mode: 'light' } as const;
      assert.deepEqual(await Promise.all([first, retry]), [receipt, receipt]);
      assert.deepEqual(await readDesignSystem(receipt), kit);
      assert.deepEqual(await readdir(directory), ['1.json']);
    } finally {
      release.resolve();
      await Promise.allSettled([first, retry]);
    }
  },
);

test('listing leaves out a kit with a damaged header and keeps every other kit', async (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  await save(userKit('readable-kit'));
  const damaged = join(canvasDir(), 'design-systems', 'damaged-kit');
  await mkdir(damaged, { recursive: true });
  await writeFile(join(damaged, '1.json'), JSON.stringify(userKit('damaged-kit')) + '\n');

  const ids = (await listDesignSystems()).map((entry) => entry.id);

  assert.deepEqual(ids.slice(0, 2), ['auto', 'droidex']);
  assert.ok(ids.includes('readable-kit'));
  assert.ok(!ids.includes('damaged-kit'));
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /damaged-kit version 1/);
});

test('an unusable kit is refused before anything is written', async () => {
  const refusals: [string, DesignSystem][] = [
    ['an escaping path', withFiles('escape-kit', { '../outside.tsx': 'export const a = 1;\n' })],
    [
      'an invalid custom property name',
      withTokens('malformed-token-kit', { '--ds_Accent': '#000' }, { '--ds_Accent': '#fff' }),
    ],
    [
      'a token value that closes its rule',
      withTokens(
        'injected-kit',
        { '--ds-accent': '#000; } body { display: none' },
        { '--ds-accent': '#fff' },
      ),
    ],
    [
      'a token name that is not a custom property',
      withTokens('named-kit', { accent: '#000' }, { accent: '#fff' }),
    ],
  ];

  for (const [reason, kit] of refusals) {
    await assert.rejects(save(kit), CanvasCommandError, reason);
    await assert.rejects(
      readDesignSystem({ id: kit.id, version: 1, mode: 'light' }),
      CanvasCommandError,
      reason,
    );
  }
});

test('concurrent saves onto one base publish exactly one of them', async () => {
  const kit = userKit('contested-kit');
  const rival = { ...kit, name: 'Rival' };

  const outcomes = await Promise.allSettled([
    save(kit, { mutationId: 'first' }),
    save(rival, { mutationId: 'rival' }),
  ]);

  const saved = outcomes.filter((outcome) => outcome.status === 'fulfilled');
  const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
  assert.equal(saved.length, 1, 'one writer publishes');
  assert.equal(refused.length, 1, 'the other is told its base is stale');
  const reason: unknown = refused[0]?.reason;
  assert.ok(reason instanceof CanvasCommandError);
  assert.equal(reason.code, 'revision_conflict');
  assert.equal(reason.latestVersion, 1);

  // Whichever won, the stored kit is one of the two intact, never a blend.
  const stored = await readDesignSystem({ id: 'contested-kit', version: 1, mode: 'light' });
  assert.ok(stored.name === kit.name || stored.name === rival.name);
});

test('a deleted kit leaves the list but stays readable, and restoring it lists it again', async (t) => {
  const kit = userKit('deleted-kit');
  const ref = await save(kit);
  const isListed = async () => (await listDesignSystems()).some((entry) => entry.id === kit.id);

  await setDesignSystemDeleted(kit.id, true, 'delete-once');
  assert.equal(await isListed(), false);
  assert.deepEqual(await readDesignSystem(ref), kit);
  await assert.rejects(save({ ...kit, version: 2 }), { code: 'invalid_input' });

  await setDesignSystemDeleted(kit.id, false, 'undo-once');
  assert.equal(await isListed(), true);
  // A delete whose answer was lost and is retried after its Undo is not applied again.
  await setDesignSystemDeleted(kit.id, true, 'delete-once');
  assert.equal(await isListed(), true);

  // A duplicate that overlaps its delete waits for it, so it cannot land after the Undo.
  const tombstone = join(canvasDir(), 'design-systems', kit.id, 'deleted');
  const releaseDuplicate = deferred();
  let tombstoneOpens = 0;
  const open = fs.open;
  const mockedOpen = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    if (args[0] === tombstone && ++tombstoneOpens === 2) await releaseDuplicate.promise;
    return open(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mockedOpen.mock.restore();
    syncBuiltinESMExports();
  });
  const first = setDesignSystemDeleted(kit.id, true, 'delete-twice');
  const duplicate = setDesignSystemDeleted(kit.id, true, 'delete-twice');
  await first;
  await setDesignSystemDeleted(kit.id, false, 'undo-twice');
  releaseDuplicate.resolve();
  await duplicate;
  assert.equal(await isListed(), true);
});

test('a v1.6 version at its old limits reads as a valid document, builds, and saves on as one', async (t) => {
  const directory = join(canvasDir(), 'design-systems', 'legacy-kit');
  await mkdir(directory, { recursive: true });
  const modes = {
    light: { '--ds-canvas': '#ffffff', '--ds-accent': '#1d4ed8', '--brand-ink': '#111111' },
    dark: { '--ds-canvas': '#0b0b0c', '--ds-accent': '#93c5fd', '--brand-ink': '#eeeeee' },
  };
  // v1.6 allowed 16 KiB of guidance, 64 examples, 256 KiB each and 1 MiB together.
  const guidance = Array.from({ length: 1000 }, (_, line) => `Rule ${String(line)}: be quiet.\n\n`)
    .join('')
    .slice(0, DESIGN_SYSTEM_LIMITS.maxGuidanceBytes);
  const { files, examples: kitExamples } = userKit('legacy-kit');
  const examples: Record<string, string> = {
    ...kitExamples,
    'Large.tsx': `// ${'x'.repeat(256 * 1024 - 4)}\n`,
  };
  while (Object.keys(examples).length < CANVAS_LIMITS.maxSourceFilesPerDesign)
    examples[`Filler${String(Object.keys(examples).length)}.tsx`] = `// ${'x'.repeat(12 * 1024)}\n`;
  const swatches = {
    light: { surface: '#ffffff', accent: '#1d4ed8' },
    dark: { surface: '#0b0b0c', accent: '#93c5fd' },
  };
  const summary = { id: 'legacy-kit', version: 1, name: 'Legacy', kind: 'user', swatches };
  const system = { id: 'legacy-kit', version: 1, name: 'Legacy', modes, files, guidance, examples };
  await writeFile(
    join(directory, '1.json'),
    `{"summary":${JSON.stringify(summary)},\n"system":${JSON.stringify(system)},"mutationId":"legacy"}\n`,
  );

  const listed = (await listDesignSystems()).find((entry) => entry.id === 'legacy-kit');
  assert.deepEqual(
    { ...listed, savedAt: null },
    { ...summary, cover: false, savedAt: null, proposal: false },
  );
  const converted = await readDesignSystem({ id: 'legacy-kit', version: 1, mode: 'light' });
  assert.ok(designSystemSchema.safeParse(converted).success);
  assert.deepEqual(kitModes(converted.sections), modes);
  // Longer than one note holds, so it continues between paragraphs in the next.
  const notes = converted.sections[0]?.items.flatMap((item) =>
    item.kind === 'note' ? [item] : [],
  );
  assert.deepEqual(
    notes?.map((note) => note.label),
    ['guidance.md', 'guidance-2.md', 'guidance-3.md'],
  );
  assert.equal(notes?.map((note) => note.body).join(''), guidance);
  assert.ok(notes?.slice(0, -1).every((note) => note.body.endsWith('\n\n')));
  assert.deepEqual([converted.files, converted.examples, converted.cover], [files, examples, null]);

  const compiler = new CompilerWorker();
  t.after(() => compiler.terminate());
  for (const mode of ['light', 'dark'] as const) {
    const design = await compiler.compile(
      {
        kind: 'design',
        designId: 'pinned',
        revisionId: 'revision-1',
        generation: 1,
        files: { 'main.tsx': examples['Panel.tsx'] },
        designSystem: { id: 'legacy-kit', version: 1, mode },
        designSystemAdherence: 'off',
      },
      new AbortController().signal,
    );
    assert.deepEqual(design.diagnostics, [], 'a frame pinned to it keeps building');
    assert.ok(design.html.includes(modes[mode]['--brand-ink']));
  }

  const next = await save({ ...converted, version: 2 });
  assert.deepEqual(await readDesignSystem(next), { ...converted, version: 2 });
});

test('a linked kit directory is refused instead of followed', async (t) => {
  const outside = await scratchDirectory(t);
  const linked = join(canvasDir(), 'design-systems', 'linked-kit');
  await mkdir(join(canvasDir(), 'design-systems'), { recursive: true });
  await symlink(outside, linked, 'dir');
  t.after(() => rm(linked, { force: true }));

  await assert.rejects(save(userKit('linked-kit')), (error) => {
    assert.ok(error instanceof CanvasCommandError);
    assert.equal(error.code, 'storage_failed');
    return true;
  });
  await assert.rejects(
    readDesignSystem({ id: 'linked-kit', version: 1, mode: 'light' }),
    CanvasCommandError,
  );
  assert.deepEqual(await readdir(outside), [], 'nothing was written through the link');
});

async function scratchDirectory(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-canvas-kit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function observeDirectorySync(
  t: TestContext,
  observe: (path: string) => void | Promise<void>,
): void {
  const open = fs.open;
  const mockedOpen = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const file = await open(...args);
    const [path, flags] = args;
    if (typeof path === 'string' && flags === constants.O_RDONLY) {
      const sync = file.sync.bind(file);
      t.mock.method(file, 'sync', async () => {
        await observe(path);
        await sync();
      });
    }
    return file;
  });
  syncBuiltinESMExports();
  t.after(() => {
    mockedOpen.mock.restore();
    syncBuiltinESMExports();
  });
}

function save(kit: DesignSystem, options: { mutationId?: string; savedBy?: SavedBy } = {}) {
  return saveDesignSystem(kit, {
    mutationId: options.mutationId ?? `save-${kit.id}-${String(kit.version)}`,
    baseVersion: kit.version > 1 ? kit.version - 1 : null,
    savedBy: options.savedBy ?? { actor: 'user' },
  });
}

const PANEL_NOTE: DocumentPart = {
  kind: 'note',
  label: 'panel.md',
  body: 'Use the panel for every grouped block.',
};

function userKit(id: string, notes: DocumentPart[] = [PANEL_NOTE]): DesignSystem {
  return {
    id,
    version: 1,
    name: 'Studio',
    cover: null,
    sections: buildDocument({
      tokens: {
        light: { '--ds-canvas': '#ffffff', '--ds-accent': '#1d4ed8' },
        dark: { '--ds-canvas': '#0b0b0c', '--ds-accent': '#93c5fd' },
      },
      overview: notes,
      components: [
        { kind: 'preview', title: 'Panel', example: 'Panel.tsx', width: 480, height: 320 },
      ],
    }),
    files: {
      'index.tsx': `export function Panel({ children }: { children: unknown }) {
  return <div className="p-4">{children as never}</div>;
}
`,
    },
    examples: { 'Panel.tsx': 'export default function Example() {\n  return <p>hey</p>;\n}\n' },
  };
}

function withTokens(
  id: string,
  light: Record<string, string>,
  dark: Record<string, string>,
): DesignSystem {
  return { ...userKit(id), sections: buildDocument({ tokens: { light, dark } }) };
}

function withFiles(id: string, files: Record<string, string>): DesignSystem {
  return { ...userKit(id), files };
}
