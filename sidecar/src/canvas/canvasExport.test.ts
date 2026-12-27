import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { startBridgeServer } from '../bridgeServer.js';
import { saveImageIn } from './canvasAssets.js';
import { CanvasFiles } from './canvasFiles.js';
import { CanvasCommandError } from './canvasError.js';
import { exportCanvasSource } from './canvasExport.js';
import { ProjectExports, type ProjectExportAdmission } from './projectExports.js';
import { kitGuidance } from './designSystemDocument.js';
import { readDesignSystem, saveDesignSystem } from './designSystems.js';
import { SAMPLE_KIT } from '../testing/sampleKit.js';
import { createHarness } from '../testing/sessionLifecycleHarness.js';
import type { DesignSystemRef } from '@droidex/protocol';

const canvasId = 'export-canvas';
const ref = { designId: 'hey', revisionId: 'revision-1' };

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

/** Runs `act` just before each staged file is written, with its content and its place in the order. */
async function onEachWrite(
  t: TestContext,
  scratch: string,
  act: (content: unknown, write: number) => Promise<void> | void,
) {
  const probe = await open(join(scratch, '.probe'), 'w');
  const fileHandle = Object.getPrototypeOf(probe) as { writeFile: typeof probe.writeFile };
  const originalWrite = fileHandle.writeFile;
  await probe.close();
  await rm(join(scratch, '.probe'));
  let writes = 0;
  const { mock } = t.mock.method(
    fileHandle,
    'writeFile',
    async function (
      this: typeof probe,
      content: Parameters<typeof probe.writeFile>[0],
      options?: Parameters<typeof probe.writeFile>[1],
    ) {
      writes += 1;
      await act(content, writes);
      return originalWrite.call(this, content, options);
    },
  );
  return mock;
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

test('a failed or aborted later write leaves no partial export, and the export can be retried', async (t) => {
  const { root, destination } = await profile(t);
  await saveRevision(root, { 'main.tsx': 'export default () => null;' }, await saveTinyKit());
  const leavesNothing = async () => {
    assert.deepEqual(await fileSet(destination), []);
    assert.deepEqual(
      (await readdir(root)).filter((name) => name.startsWith('.export-')),
      [],
    );
  };

  const failing = await onEachWrite(t, root, (content) => {
    if (typeof content === 'string' && content.includes('Canvas preview:'))
      throw new Error('later write failed');
  });
  await assert.rejects(exportCanvasSource(canvasId, ref, destination), CanvasCommandError);
  assert.ok(failing.callCount() > 1);
  await leavesNothing();
  failing.restore();

  const abort = new AbortController();
  const aborting = await onEachWrite(t, root, (_content, write) => {
    if (write === 2) abort.abort();
  });
  await assert.rejects(exportCanvasSource(canvasId, ref, destination, abort.signal), {
    name: 'AbortError',
  });
  assert.ok(aborting.callCount() >= 2);
  await leavesNothing();
  aborting.restore();

  await exportCanvasSource(canvasId, ref, destination);
  assert.ok((await fileSet(destination)).includes('build.mjs'));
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
  const readme = join(project, 'design/hey/README.md');
  const existing = Buffer.from([0, 255, 1, 2]);
  await writeFile(readme, existing);
  assert.deepEqual(await exportTo('project-chat', 'design/hey'), {
    status: 400,
    body: {
      code: 'invalid_input',
      message: 'The chosen folder is not empty. Choose an empty folder.',
    },
  });
  assert.deepEqual(await readFile(readme), existing);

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
  const writes = await onEachWrite(t, root, async (_content, write) => {
    if (write > 1) return;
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
  assert.ok(writes.callCount() > 0);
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
  const writes = await onEachWrite(t, root, () => {
    closing ??= chats.lifecycle.close('project-chat');
  });

  assert.deepEqual(await exportTo('project-chat', 'design/hey'), {
    status: 400,
    body: {
      code: 'scope_expired',
      message: 'The chat closed before the export finished. Nothing was published.',
    },
  });
  assert.ok(writes.callCount() > 0);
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
