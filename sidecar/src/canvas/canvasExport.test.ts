import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { startBridgeServer } from '../bridgeServer.js';
import { saveImageIn } from './canvasAssets.js';
import { CanvasFiles } from './canvasFiles.js';
import { CanvasCommandError } from './canvasError.js';
import { exportCanvasSource } from './canvasExport.js';
import { projectMapping } from './canvasProjectExport.js';
import { ProjectExports, type ProjectExportAdmission } from './projectExports.js';
import { kitGuidance } from './designSystemDocument.js';
import { importDesignSystem } from './designSystemImport.js';
import { importProjectDesignSystem } from './designSystemProject.js';
import { exportDesignSystem } from './designSystemExport.js';
import { readDesignSystem, saveDesignSystem } from './designSystems.js';
import { systemsRoot } from './designSystemStorage.js';
import { SAMPLE_KIT } from '../testing/sampleKit.js';
import { LIBRARY, project } from '../testing/shadcnLibraryFixture.js';
import { createHarness } from '../testing/sessionLifecycleHarness.js';
import type { DesignSystemRef } from '@droidex/protocol';

const canvasId = 'export-canvas';
const ref = { designId: 'hey', revisionId: 'revision-1' };
const defaultKit = { id: 'droidex', version: 1, mode: 'light' } as const;

/** The smallest valid kit: export staging and path behavior do not depend on a built-in kit's content. */
async function saveTinyKit() {
  return await saveDesignSystem(
    {
      id: 'export-tiny',
      name: 'Export tiny',
      cover: null,
      sections: [],
      files: { 'index.tsx': 'export {};\n' },
      examples: {},
    },
    { mutationId: 'export-tiny-kit', baseVersion: null, savedBy: { actor: 'user' } },
  );
}

/** An image as a canvas or the kit store keeps it: the bytes and the record beside them. */
async function ownImage(owner: string, image: Buffer): Promise<string> {
  const assetId = createHash('sha256').update(image).digest('hex');
  await mkdir(owner, { recursive: true });
  const asset = {
    assetId,
    mediaType: 'image/png',
    byteLength: image.length,
    width: 1,
    height: 1,
  } as const;
  await saveImageIn(owner, asset, image);
  return assetId;
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function canvasOwner(root: string): string {
  return join(root, 'canvases', canvasId);
}

async function profile(t: TestContext): Promise<{ root: string; destination: string }> {
  const root = await mkdtemp(join(tmpdir(), 'canvas-export-'));
  const previous = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, 'canvases'));
  const destination = join(root, 'export');
  await mkdir(destination);
  return { root, destination };
}

async function saveRevision(root: string, files: Record<string, string>, kit: DesignSystemRef) {
  const storage = new CanvasFiles(join(root, 'canvases'));
  await storage.publishRevision(
    canvasId,
    {
      version: 1,
      ...ref,
      parentRevisionId: null,
      designSystem: kit,
      createdAt: 1,
    },
    new Map(Object.entries(files)),
  );
}

async function fileSet(root: string, prefix = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...(await fileSet(root, path)));
    else files.push(path);
  }
  return files.sort();
}

function embeddedFontIds(css: string): string[] {
  return [...css.matchAll(/data:font\/woff2;base64,([A-Za-z0-9+/=]+)/g)].map((match) =>
    createHash('sha256').update(Buffer.from(match[1], 'base64')).digest('hex'),
  );
}

test('exports the exact revision, referenced image, and complete pinned kit', async (t) => {
  const { root, destination } = await profile(t);
  const font = Buffer.from('wOF2test-font');
  const fontId = createHash('sha256').update(font).digest('hex');
  const kit = await saveDesignSystem(
    {
      ...SAMPLE_KIT,
      id: 'export-kit',
      name: 'Export kit',
      files: {
        ...SAMPLE_KIT.files,
        'tokens.css': `${SAMPLE_KIT.files['tokens.css']}\n@font-face { font-family: Export; src: url(data:font/woff2;base64,${font.toString('base64')}); }`,
        'fonts/OFL.txt': 'Open Font License',
      },
    },
    { mutationId: 'export-kit', baseVersion: null, savedBy: { actor: 'user' } },
  );
  const image = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489',
    'hex',
  );
  const assetId = await ownImage(canvasOwner(root), image);
  const source = `export default function Hey(){return <img src="canvas-asset:${assetId}" alt="Hey"/>}`;
  await saveRevision(root, { 'main.tsx': source, 'style.css': 'h1 { color: red; }' }, kit);

  const result = await exportCanvasSource(canvasId, ref, destination);
  const system = await readDesignSystem(kit);
  const expected = [
    'README.md',
    `assets/${assetId}`,
    'build.mjs',
    'canvas-export/guidance.md',
    'canvas-export/modes.json',
    'canvas-export/tailwind-config.json',
    ...Object.keys(system.examples).map((path) => `canvas-export/examples/${path}`),
    ...Object.keys(system.files).map((path) => `design-system/${path}`),
    'design-system.json',
    ...embeddedFontIds(system.files['fonts.css'] + system.files['tokens.css']).map(
      (id) => `fonts/${id}.woff2`,
    ),
    'package.json',
    'src/main.tsx',
    'src/style.css',
  ].sort();
  assert.deepEqual(await fileSet(destination), expected);
  assert.equal(result.filesWritten, expected.length);
  assert.equal(await readFile(join(destination, 'src/main.tsx'), 'utf8'), source);
  assert.doesNotMatch(await readFile(join(destination, 'README.md'), 'utf8'), /## Mapping/);
  assert.deepEqual(await readFile(join(destination, 'assets', assetId)), image);
  assert.deepEqual(await readFile(join(destination, 'fonts', `${fontId}.woff2`)), font);
  assert.equal(
    await readFile(join(destination, 'canvas-export/guidance.md'), 'utf8'),
    kitGuidance(system.name, system.sections),
  );
  for (const [path, content] of Object.entries(system.examples)) {
    assert.equal(
      await readFile(join(destination, 'canvas-export/examples', path), 'utf8'),
      content,
    );
  }
  for (const path of expected) {
    const content = await readFile(join(destination, path));
    assert.ok(!content.includes(Buffer.from(root)), `${path} exposed the profile path`);
  }
});

test('a collision leaves the existing file byte-identical', async (t) => {
  const { root, destination } = await profile(t);
  await saveRevision(root, { 'main.tsx': 'export default () => null;' }, await saveTinyKit());
  const existing = Buffer.from([0, 255, 1, 2]);
  await writeFile(join(destination, 'README.md'), existing);

  await assert.rejects(exportCanvasSource(canvasId, ref, destination), (error) => {
    assert.ok(error instanceof CanvasCommandError);
    assert.equal(error.code, 'invalid_input');
    return true;
  });
  assert.deepEqual(await readFile(join(destination, 'README.md')), existing);
  assert.deepEqual(await fileSet(destination), ['README.md']);
});

test('a failed later write leaves no partial export and can be retried', async (t) => {
  const { root, destination } = await profile(t);
  await saveRevision(root, { 'main.tsx': 'export default () => null;' }, await saveTinyKit());
  const probe = await open(join(destination, 'probe'), 'w');
  const fileHandle = Object.getPrototypeOf(probe) as { writeFile: typeof probe.writeFile };
  const originalWrite = fileHandle.writeFile;
  await probe.close();
  await rm(join(destination, 'probe'));
  let writes = 0;
  const failure = t.mock.method(
    fileHandle,
    'writeFile',
    async function (
      this: typeof probe,
      content: Parameters<typeof probe.writeFile>[0],
      options?: Parameters<typeof probe.writeFile>[1],
    ) {
      writes += 1;
      if (typeof content === 'string' && content.includes('Canvas preview:'))
        throw new Error('later write failed');
      return originalWrite.call(this, content, options);
    },
  );

  await assert.rejects(exportCanvasSource(canvasId, ref, destination), CanvasCommandError);
  assert.ok(writes > 1);
  assert.deepEqual(await fileSet(destination), []);
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.startsWith('.export-')),
    [],
  );

  failure.mock.restore();
  await exportCanvasSource(canvasId, ref, destination);
  assert.ok((await fileSet(destination)).includes('build.mjs'));
});

test('an aborted export removes its staging directory', async (t) => {
  const { root, destination } = await profile(t);
  await saveRevision(root, { 'main.tsx': 'export default () => null;' }, await saveTinyKit());
  const probe = await open(join(destination, 'probe'), 'w');
  const fileHandle = Object.getPrototypeOf(probe) as { writeFile: typeof probe.writeFile };
  const originalWrite = fileHandle.writeFile;
  await probe.close();
  await rm(join(destination, 'probe'));
  const abort = new AbortController();
  let writes = 0;
  t.mock.method(
    fileHandle,
    'writeFile',
    async function (
      this: typeof probe,
      content: Parameters<typeof probe.writeFile>[0],
      options?: Parameters<typeof probe.writeFile>[1],
    ) {
      writes += 1;
      if (writes === 2) abort.abort();
      return originalWrite.call(this, content, options);
    },
  );

  await assert.rejects(exportCanvasSource(canvasId, ref, destination, abort.signal), {
    name: 'AbortError',
  });
  assert.ok(writes >= 2);
  assert.deepEqual(await fileSet(destination), []);
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.startsWith('.export-')),
    [],
  );
});

test('the renderer bridge token cannot invoke host-only export', async (t) => {
  const { root, destination } = await profile(t);
  await saveRevision(root, { 'main.tsx': 'export default () => null;' }, await saveTinyKit());
  const bridge = startBridgeServer({
    requestedPort: 0,
    token: 'renderer-token',
    canvasExportToken: 'host-token',
    onCommand: async () => undefined,
  });
  t.after(() => bridge.close());
  await bridge.ready;
  const url = `http://127.0.0.1:${String(bridge.port)}/canvas/source-export`;
  const body = JSON.stringify({ canvasId, ref, destinationDirectory: destination });
  const unauthorized = await fetch(url, {
    method: 'POST',
    headers: { 'x-canvas-export-token': 'renderer-token' },
    body,
  });
  assert.equal(unauthorized.status, 404);
  assert.deepEqual(await fileSet(destination), []);
  const malformed = await fetch(url, {
    method: 'POST',
    headers: { 'x-canvas-export-token': 'host-token' },
    body: JSON.stringify({ canvasId, ref, destinationDirectory: destination, extra: true }),
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    code: 'invalid_input',
    message: 'Choose a Canvas revision to export.',
  });
});

/** Answers export to project requests over the host route, admitting chats as `admit` says. */
async function projectRoute(
  t: TestContext,
  admit: (appSessionId: string) => ProjectExportAdmission | null,
) {
  const bridge = startBridgeServer({
    requestedPort: 0,
    token: 'renderer-token',
    canvasExportToken: 'host-token',
    admitProjectExport: admit,
    onCommand: async () => undefined,
  });
  t.after(() => bridge.close());
  await bridge.ready;
  return async (appSessionId: string, folder: string) => {
    const response = await fetch(`http://127.0.0.1:${String(bridge.port)}/canvas/source-export`, {
      method: 'POST',
      headers: { 'x-canvas-export-token': 'host-token' },
      body: JSON.stringify({ canvasId, ref, project: { appSessionId, folder } }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

/** Runs `act` once, just before the export's first staged file is written. */
async function beforeFirstWrite(t: TestContext, scratch: string, act: () => Promise<void> | void) {
  const probe = await open(join(scratch, '.probe'), 'w');
  const fileHandle = Object.getPrototypeOf(probe) as { writeFile: typeof probe.writeFile };
  const originalWrite = fileHandle.writeFile;
  await probe.close();
  await rm(join(scratch, '.probe'));
  let acted = false;
  t.mock.method(
    fileHandle,
    'writeFile',
    async function (
      this: typeof probe,
      content: Parameters<typeof probe.writeFile>[0],
      options?: Parameters<typeof probe.writeFile>[1],
    ) {
      if (!acted) {
        acted = true;
        await act();
      }
      return originalWrite.call(this, content, options);
    },
  );
  return () => acted;
}

test('an export to project writes a new folder inside the chat project and never leaves it', async (t) => {
  const { root } = await profile(t);
  const project = join(root, 'project');
  const outside = join(root, 'outside');
  await mkdir(project);
  await mkdir(outside);
  const exports = new ProjectExports();
  const exportTo = await projectRoute(t, (appSessionId) =>
    appSessionId === 'project-chat' ? exports.admit(appSessionId, project) : null,
  );

  // A revision that cannot be read makes no folder in the project.
  assert.equal((await exportTo('project-chat', 'design/hey')).status, 400);
  assert.deepEqual(await readdir(project), []);
  await saveRevision(root, { 'main.tsx': 'export default () => null;' }, await saveTinyKit());
  const written = await exportTo('project-chat', 'design/hey');
  assert.equal(written.status, 200);
  assert.ok((await fileSet(join(project, 'design/hey'))).includes('src/main.tsx'));
  assert.deepEqual(await exportTo('project-chat', 'design/hey'), {
    status: 400,
    body: {
      code: 'invalid_input',
      message: 'The chosen folder is not empty. Choose an empty folder.',
    },
  });

  await symlink(outside, join(project, 'linked'));
  for (const folder of ['../outside', 'linked/hey', '/tmp/hey']) {
    const refused = await exportTo('project-chat', folder);
    assert.equal(refused.status, 400, folder);
    assert.equal(refused.body.code, 'invalid_input', folder);
  }
  assert.deepEqual(await fileSet(outside), []);
  assert.deepEqual(await exportTo('folderless-chat', 'design/hey'), {
    status: 400,
    body: {
      code: 'invalid_input',
      message: 'This chat has no project folder. Start the chat in a project to export to it.',
    },
  });
});

test('a project folder whose parent becomes a link mid-export writes nothing outside and publishes nothing', async (t) => {
  const { root } = await profile(t);
  await saveRevision(root, { 'main.tsx': 'export default () => null;' }, await saveTinyKit());
  const project = join(root, 'project');
  await mkdir(project);
  const outside = join(root, 'outside');
  await mkdir(join(outside, 'hey'), { recursive: true });
  const exports = new ProjectExports();
  const exportTo = await projectRoute(t, (appSessionId) => exports.admit(appSessionId, project));
  const design = join(project, 'design');
  const swapped = await beforeFirstWrite(t, root, async () => {
    await rename(design, `${design}-moved`);
    await symlink(outside, design);
  });

  assert.deepEqual(await exportTo('project-chat', 'design/hey'), {
    status: 400,
    body: {
      code: 'invalid_source_path',
      message: 'The export folder moved while it was written. Nothing was published there.',
    },
  });
  assert.ok(swapped());
  assert.deepEqual(await readdir(outside), ['hey']);
  assert.deepEqual(await readdir(join(outside, 'hey')), []);
  assert.deepEqual(await readdir(join(`${design}-moved`, 'hey')), []);
});

test('closing the chat for good stops its export to project before anything is published', async (t) => {
  const { root } = await profile(t);
  await saveRevision(root, { 'main.tsx': 'export default () => null;' }, await saveTinyKit());
  const project = join(root, 'project');
  await mkdir(project);
  const exports = new ProjectExports();
  const chats = createHarness([], undefined, { projectExports: exports });
  const exportTo = await projectRoute(t, (appSessionId) => exports.admit(appSessionId, project));
  let closing: Promise<void> | undefined;
  const closed = await beforeFirstWrite(t, root, () => {
    closing = chats.lifecycle.close('project-chat');
  });

  assert.deepEqual(await exportTo('project-chat', 'design/hey'), {
    status: 400,
    body: {
      code: 'scope_expired',
      message: 'The chat closed before the export finished. Nothing was published.',
    },
  });
  assert.ok(closed());
  await closing;
  assert.deepEqual(await readdir(join(project, 'design')), ['hey']);
  assert.deepEqual(await readdir(join(project, 'design', 'hey')), []);
});
test('refuses linked destination paths and escaping revision paths', async (t) => {
  const { root, destination } = await profile(t);
  await saveRevision(root, { 'main.tsx': 'export default () => null;' }, await saveTinyKit());
  const outside = join(root, 'outside');
  await mkdir(outside);
  await symlink(outside, join(destination, 'src'));
  await assert.rejects(exportCanvasSource(canvasId, ref, destination), (error) => {
    assert.ok(error instanceof CanvasCommandError);
    assert.equal(error.code, 'invalid_source_path');
    return true;
  });
  assert.deepEqual(await fileSet(outside), []);

  await rm(join(destination, 'src'));
  const metadata = join(root, 'canvases', canvasId, 'revisions', ref.revisionId, 'revision.json');
  const revision = JSON.parse(await readFile(metadata, 'utf8'));
  revision.files = ['../escape.tsx'];
  await writeFile(metadata, JSON.stringify(revision));
  await assert.rejects(exportCanvasSource(canvasId, ref, destination), CanvasCommandError);
  assert.deepEqual(await fileSet(destination), []);
});

test('a kit imported from a project is copied, and the README names each kit token’s alias', async (t) => {
  const { root, destination } = await profile(t);
  const imported = importDesignSystem(
    [
      {
        kind: 'css',
        text: ':root { --primary: 222 47% 11%; --background: 0 0% 100%; --brand-500: #f97316; }',
        file: 'src/styles/tokens.css',
      },
    ],
    {
      id: 'project-kit',
      name: 'Project kit',
      provenance: { project: { name: 'shop', files: ['src/styles/tokens.css'] } },
    },
  );
  assert.equal(imported.status, 'imported');
  const kit = await saveDesignSystem(imported.system, {
    mutationId: 'project-kit',
    baseVersion: null,
    savedBy: { actor: 'user' },
  });
  const source = 'export default () => <p style={{ color: "var(--ds-accent)" }}>Hey</p>;';
  await saveRevision(root, { 'main.tsx': source }, kit);

  await exportCanvasSource(canvasId, ref, destination);
  // The import wrapped --primary's bare channels in hsl(), so a rewrite to it would break.
  assert.equal(await readFile(join(destination, 'src/main.tsx'), 'utf8'), source);
  assert.ok((await fileSet(destination)).includes('design-system/index.tsx'));
  const readme = await readFile(join(destination, 'README.md'), 'utf8');
  assert.match(readme, /## Mapping to shop/);
  assert.match(readme, /\| `@droidex\/design-system` \| `design-system\/`, copied \|/);
  // The kit keeps only normalised names, so the README claims no original spelling.
  assert.match(readme, /\| `--ds-accent` \| `--ds-primary` \|/);
  assert.match(readme, /\| `--ds-canvas` \| `--ds-background` \|/);
  assert.match(readme, /\| `--ds-brand-500` \| none \|/);
  assert.match(readme, /\| `--ds-radius-sm` \| none \|/);
  assert.doesNotMatch(readme, /^\| `--ds-primary` \|/m);
  assert.doesNotMatch(readme, /imported from|\| `--primary` \|/);
});

test("an export to project of a kit made from the project's library imports its components, until one is gone", async (t) => {
  const { root } = await profile(t);
  const folder = await project(t, LIBRARY);
  const imported = await importProjectDesignSystem(
    folder,
    [{ path: 'components.json', kind: 'shadcn' }],
    { id: 'acme', name: 'Acme' },
  );
  assert.equal(imported.status, 'imported');
  const kit = await saveDesignSystem(imported.system, {
    mutationId: 'acme',
    baseVersion: null,
    savedBy: { actor: 'user' },
  });
  const image = await ownImage(canvasOwner(root), PNG);
  const source = `import { Button } from '@droidex/design-system';
export default () => <Button><img src="canvas-asset:${image}" /></Button>;
`;
  await saveRevision(root, { 'main.tsx': source }, kit);
  const exports = new ProjectExports();
  const exportTo = await projectRoute(t, (appSessionId) => exports.admit(appSessionId, folder));

  assert.equal((await exportTo('project-chat', 'design/hey')).status, 200);
  const rewritten = join(folder, 'design/hey');
  assert.deepEqual(await fileSet(rewritten), [
    'README.md',
    `assets/${image}`,
    'canvas-export/guidance.md',
    'src/main.tsx',
  ]);
  assert.match(
    await readFile(join(rewritten, 'src/main.tsx'), 'utf8'),
    /^import \{ Button \} from '@\/components\/ui\/button';$/m,
  );

  await rm(join(folder, 'components/ui/button.tsx'));
  assert.equal((await exportTo('project-chat', 'design/copied')).status, 200);
  const copied = join(folder, 'design/copied');
  const files = await fileSet(copied);
  assert.ok(files.includes('design-system/index.tsx') && files.includes('package.json'));
  assert.equal(await readFile(join(copied, 'src/main.tsx'), 'utf8'), source);
  assert.match(
    await readFile(join(copied, 'README.md'), 'utf8'),
    /## Why the kit is copied\n\n[^#]*components\/ui\/button\.tsx/,
  );
});

test('the README keeps a project name and path with backticks or line breaks on their own line', () => {
  const imported = importDesignSystem(
    [{ kind: 'css', text: ':root { --primary: 222 47% 11%; }', file: 'a`b.css' }],
    {
      id: 'odd-kit',
      name: 'Odd kit',
      provenance: { project: { name: 'shop\n## Owned', files: ['a`b.css'] } },
    },
  );
  assert.equal(imported.status, 'imported');
  const mapping = projectMapping(imported.system) ?? '';
  assert.match(mapping, /^## Mapping to shop \\#\\# Owned$/m);
  assert.match(mapping, /^This kit was read from ``a`b\.css`` in shop \\#\\# Owned\.$/m);
});
test('kit images travel with canvas and kit exports, one file per image', async (t) => {
  const { root, destination } = await profile(t);
  const cover = Buffer.concat([PNG, Buffer.from('cover')]);
  const texture = Buffer.concat([PNG, Buffer.from('texture')]);
  const coverId = await ownImage(systemsRoot(), cover);
  const textureId = await ownImage(systemsRoot(), texture);
  // The same bytes as a canvas image and a kit image are still one export file.
  const sharedId = await ownImage(systemsRoot(), PNG);
  await ownImage(canvasOwner(root), PNG);
  const kit = await saveDesignSystem(
    {
      ...SAMPLE_KIT,
      id: 'image-kit',
      name: 'Image kit',
      cover: { kind: 'image', assetId: coverId },
      files: {
        ...SAMPLE_KIT.files,
        'tokens.css': `${SAMPLE_KIT.files['tokens.css']}\n.texture { background: url(kit-asset:${textureId}); }`,
      },
      examples: {
        ...SAMPLE_KIT.examples,
        'hero/cover.tsx': `export default () => <img src="kit-asset:${textureId}" />;`,
      },
    },
    { mutationId: 'image-kit', baseVersion: null, savedBy: { actor: 'user' } },
  );
  const source = `export default () => <><img src="canvas-asset:${sharedId}" /><img src="kit-asset:${sharedId}" /></>;`;
  await saveRevision(root, { 'main.tsx': source }, kit);

  await exportCanvasSource(canvasId, ref, destination);
  const canvasImages = (await fileSet(destination)).filter((path) => path.startsWith('assets/'));
  assert.deepEqual(canvasImages, [`assets/${sharedId}`, `assets/${textureId}`].sort());
  assert.deepEqual(await readFile(join(destination, 'assets', textureId)), texture);

  const kitDestination = join(root, 'kit-export');
  await mkdir(kitDestination);
  await exportDesignSystem(kit, kitDestination);
  const kitImages = (await fileSet(kitDestination)).filter((path) => path.startsWith('assets/'));
  assert.deepEqual(kitImages, [`assets/${coverId}`, `assets/${textureId}`].sort());
  assert.deepEqual(await readFile(join(kitDestination, 'assets', coverId)), cover);
  // Each exported file names its image by a path from where it sits.
  const tokens = await readFile(join(kitDestination, 'src', 'tokens.css'), 'utf8');
  assert.ok(tokens.includes(`url(../assets/${textureId})`));
  const example = await readFile(join(kitDestination, 'examples', 'hero', 'cover.tsx'), 'utf8');
  assert.ok(example.includes(`src="../../assets/${textureId}"`));
  assert.doesNotMatch(tokens + example, /kit-asset:/);
});

test('package.json lists a library package only when the source or kit imports it', async (t) => {
  const { root, destination } = await profile(t);
  const kit = await saveDesignSystem(
    {
      ...SAMPLE_KIT,
      id: 'library-kit',
      name: 'Library kit',
      files: {
        ...SAMPLE_KIT.files,
        'ui/dialog.tsx': `import { Dialog } from 'radix-ui';
import { cva } from 'class-variance-authority';
export const Root = Dialog.Root;
export const variants = cva('rounded-md');
`,
      },
    },
    { mutationId: 'library-kit', baseVersion: null, savedBy: { actor: 'user' } },
  );
  const source = `import { clsx } from 'clsx';
import { Slot } from '@radix-ui/react-slot';
export default function Hey() { return <Slot className={clsx('p-2')}><p>Hey</p></Slot>; }`;
  await saveRevision(root, { 'main.tsx': source }, kit);

  await exportCanvasSource(canvasId, ref, destination);
  const manifest = JSON.parse(await readFile(join(destination, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const sidecarModules = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules');
  const installed = async (name: string): Promise<string> => {
    const installedManifest = await readFile(join(sidecarModules, name, 'package.json'), 'utf8');
    return (JSON.parse(installedManifest) as { version: string }).version;
  };
  // Imported, and only these: tailwind-merge and @radix-ui/react-icons are not.
  const imported = ['@radix-ui/react-slot', 'class-variance-authority', 'clsx', 'radix-ui'];
  assert.deepEqual(Object.keys(manifest.dependencies), [
    ...['react', 'react-dom', 'lucide-react', 'recharts', 'react-is', 'simple-icons'],
    ...imported,
  ]);
  for (const name of imported) assert.equal(manifest.dependencies[name], await installed(name));
  assert.equal(
    manifest.devDependencies['tailwindcss-animate'],
    await installed('tailwindcss-animate'),
  );
});

test('package.json lists a library package however the source names it', async (t) => {
  const { root, destination } = await profile(t);
  const source = `import { twMerge } from /* merge */ 'tailwind-merge';
import { clsx } from 'cl\\u0073x';
const { Slot } = require('@radix-ui/react-slot');
const icons = import('@radix-ui/react-icons');
export default function Hey() { return <Slot className={twMerge(clsx('p-2'))}>{String(icons)}</Slot>; }`;
  await saveRevision(root, { 'main.tsx': source }, await saveTinyKit());

  await exportCanvasSource(canvasId, ref, destination);
  const manifest = JSON.parse(await readFile(join(destination, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  for (const name of ['tailwind-merge', 'clsx', '@radix-ui/react-slot', '@radix-ui/react-icons'])
    assert.ok(name in manifest.dependencies, name);
});

test('the exported Hey starter builds and serves outside the checkout without a download', async (t) => {
  const { root, destination } = await profile(t);
  const assetId = await ownImage(canvasOwner(root), PNG);
  const kitImage = Buffer.concat([PNG, Buffer.from('kit')]);
  const kitAssetId = await ownImage(systemsRoot(), kitImage);
  const source = `import { Card } from '@droidex/design-system';
export default function Hey() { return <Card className="dark:bg-black"><img src="canvas-asset:${assetId}" alt="Hey" /><img src="kit-asset:${kitAssetId}" alt="Kit" /></Card>; }`;
  await saveRevision(root, { 'main.tsx': source }, defaultKit);
  await exportCanvasSource(canvasId, ref, destination);
  const sidecarModules = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules');
  await symlink(sidecarModules, join(destination, 'node_modules'), 'dir');
  const server = spawn(process.execPath, ['build.mjs', '--serve', '--port=0'], {
    cwd: destination,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => server.kill());
  const address = await new Promise<string>((resolve, reject) => {
    let output = '';
    server.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/Canvas preview: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) resolve(match[1]);
    });
    let errors = '';
    server.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()));
    server.on('exit', (code) =>
      reject(new Error(`Exported build exited ${String(code)}: ${errors}`)),
    );
  });
  const [document, script, asset, kitAsset] = await Promise.all([
    fetch(address).then((response) => response.text()),
    fetch(`${address}/app.js`).then((response) => response.text()),
    fetch(`${address}/assets/${assetId}`),
    fetch(`${address}/assets/${kitAssetId}`),
  ]);
  assert.match(document, /canvas-root/);
  // The root has a definite height, as on the canvas, so an h-full design keeps its height.
  assert.ok(document.includes('html, body, #canvas-root { height: 100%; }'));
  assert.match(script, /Hey/);
  assert.ok(script.includes(`/assets/${kitAssetId}`) && !script.includes('kit-asset:'));
  assert.equal(asset.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), PNG);
  assert.deepEqual(Buffer.from(await kitAsset.arrayBuffer()), kitImage);
  const stylesheet = await readFile(join(destination, 'dist/style.css'), 'utf8');
  assert.match(stylesheet, /--ds-accent/);
  assert.ok(stylesheet.includes(String.raw`.dark\:bg-black:where([data-mode='dark']`));
});
