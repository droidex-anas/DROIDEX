import { canvasError } from './canvasError.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  harness,
  noRenderer,
  type Harness,
  openTurn,
  toolContent,
  type Reply,
} from '../testing/canvasMcpSupport.js';
import {
  CANVAS_PNG,
  deferred,
  holdManifestWrite,
  noteDraft,
  observedFileSystem,
  pinScratchProfile,
  userScopeFor,
} from '../testing/canvasStorageSupport.js';
import { saveLibraryItem } from './canvasLibrary.js';
import { canvasMcpInstructions, createCanvasMcpServer } from './canvasMcpServer.js';
import { instrumentSource } from './sourceElements.js';
import { CANVAS_MCP_SERVER_NAME, CANVAS_TOOL_NAMES } from './canvasMcpNames.js';
import {
  DESIGN_CANVAS_MCP_INSTRUCTIONS,
  DESIGN_SESSION_GUIDANCE,
} from './designSessionGuidance.js';

pinScratchProfile();

const droidexKit = { id: 'droidex', version: 1, mode: 'dark' } as const;
const frame = { name: 'Hey', width: 720, height: 520, designSystem: droidexKit };

/** One frame made through canvas_create, and where it landed. */
async function createFrame(call: Harness['call'], scopeId: string | undefined, mutationId: string) {
  const created = await call('canvas_create', { scopeId, mutationId, frames: [frame] });
  assert.ok(created.created);
  const [first] = created.created.frames;
  assert.ok(first);
  return { canvasId: created.created.canvasId, designId: first.designId };
}

test('eight Canvas tools are discoverable and an inactive chat cannot read', async (t) => {
  const h = await harness(t);
  assert.equal(h.server.name, CANVAS_MCP_SERVER_NAME);
  assert.deepEqual(
    h.server.tools.map((entry) => entry.name),
    [...CANVAS_TOOL_NAMES],
  );
  assert.equal((await h.call('canvas_read', {})).code, 'scope_expired');
});

test('MCP initialization carries the Design brief selected for its provider', async (t) => {
  const h = await harness(t);
  for (const [kind, purpose] of [
    ['droid', 'chat'],
    ['droid', 'design'],
    ['opencode', 'design'],
  ] as const) {
    const server = createCanvasMcpServer(
      () => Promise.resolve(h.workspace),
      h.turns,
      noRenderer,
      h.kits,
      () => 'chat-one',
      () => null,
      () => Promise.reject(new Error('Image import unavailable')),
      canvasMcpInstructions(kind, purpose),
    );
    t.after(() => server.close());
    const config = await server.start();
    assert.ok('url' in config);
    const response = await fetch(config.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'design-profile-test', version: '1' },
        },
      }),
    });
    const text = await response.text();
    const payload =
      text
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice(6) ?? text;
    const result = JSON.parse(payload).result;
    const expected = canvasMcpInstructions(kind, purpose);
    assert.equal(result?.instructions, expected);
    if (kind === 'opencode') {
      assert.equal(result.instructions, DESIGN_SESSION_GUIDANCE);
      assert.match(result.instructions, /never write generated UI to disk as a substitute/);
    } else if (purpose === 'design') {
      assert.equal(result.instructions, DESIGN_CANVAS_MCP_INSTRUCTIONS);
      assert.equal(result.instructions.includes(DESIGN_SESSION_GUIDANCE), false);
      assert.match(result.instructions, /complete working React\/TSX files/);
    } else {
      assert.equal(result.instructions, undefined);
    }
    const read = server.tools.find((entry) => entry.name === 'canvas_read');
    assert.match(read?.description ?? '', /style from[^.]*request[^.]*project[^.]*frames/);
  }
});

test('a fabricated read scope tells the model to obtain the active turn lease first', async (t) => {
  const h = await harness(t);
  h.turns.beginTurn('chat-one', undefined);
  const refused = await h.call('canvas_read', { scopeId: 'pricing-card-three-tiers' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'invalid_input');
  assert.match(refused.message ?? '', /Call canvas_read with no arguments first/);

  const read = await h.call('canvas_read', {});
  assert.equal(read.ok, true);
  assert.ok(read.scopeId);
  // The opening read carries the pinned kit, so the agent can follow it unfetched.
  assert.equal(read.designSystem?.primitives.join(' '), 'Button Card Badge Input Tabs Dialog');
  assert.equal(read.scopeId, h.turns.activeScope('chat-one')?.scopeId);
});

test('HTTP Canvas calls strictly validate raw arguments and return payload-free refusal envelopes', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  const config = await h.server.start();
  t.after(() => h.server.close());
  assert.ok('url' in config);
  for (const [name, args, code] of [
    ['canvas_read', { unexpected: 'HTTP_SENTINEL' }, 'invalid_input'],
    [
      'canvas_write',
      {
        scopeId,
        mutationId: 'invalid-path',
        designId: 'one',
        expectedRevisionId: null,
        files: { '../HTTP_SENTINEL.tsx': 'HTTP_SENTINEL' },
        deletedPaths: [],
      },
      'invalid_source_path',
    ],
  ] as const) {
    await t.test(code, async () => {
      const response = await fetch(config.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      const text = await response.text();
      assert.ok(!text.includes('HTTP_SENTINEL'));
      const data =
        text
          .split('\n')
          .find((line) => line.startsWith('data: '))
          ?.slice(6) ?? text;
      const result = JSON.parse(data).result;
      assert.ok(result);
      assert.equal(result.isError, true);
      assert.equal(JSON.parse(result.content[0].text).code, code);
    });
  }
  assert.deepEqual(h.workspace.listCanvases(), []);
});

test('theme listing is bounded, a catalog read defaults to the turn’s kit, and saving requires a client mutation ID', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  assert.equal((await h.call('canvas_read', { unknown: 'secret' })).code, 'invalid_input');
  const listed = await h.call('canvas_theme', { operation: 'list', limit: 1 });
  assert.equal(listed.ok, true);
  assert.equal(listed.systems?.length, 1);
  // With no ref it reads the turn's kit, Auto, whose catalog the shared primitives fill.
  const catalog = await h.call('canvas_theme', { operation: 'catalog', entries: ['button'] });
  assert.equal(catalog.entries?.map(({ name }) => name).join(), 'Button');
  const save = {
    scopeId,
    operation: 'save',
    kit: { id: 'mutation-required-kit', from: { copy: { id: 'droidex', version: 1 } } },
  };
  assert.equal((await h.call('canvas_theme', save)).code, 'invalid_input');
  assert.equal(
    (
      await h.call('canvas_theme', {
        ...save,
        mutationId: 'forged-provenance',
        provenance: {
          sourceCanvasId: 'other-canvas',
          revision: { designId: 'other-frame', revisionId: 'other-revision' },
        },
      })
    ).code,
    'invalid_input',
  );
  assert.equal((await h.call('canvas_theme', { ...save, mutationId: 'save-kit' })).ok, true);
});

test('read binds the newest steer, an earlier named lease stays pinned, and another chat cannot borrow it', async (t) => {
  const h = await harness(t);
  const first = h.turns.beginTurn('chat-one', {
    designs: [{ designId: 'first', revisionId: null }],
    elements: [],
    designSystem: droidexKit,
  });
  const oldId = (await h.call('canvas_read', {})).scopeId;
  first.addSteer({
    designs: [{ designId: 'steered', revisionId: null }],
    elements: [],
    designSystem: droidexKit,
  });
  assert.deepEqual(
    (await h.call('canvas_read', {})).pinned?.designs.map((ref) => ref.designId),
    ['steered'],
  );
  assert.deepEqual(
    (await h.call('canvas_read', { scopeId: oldId })).pinned?.designs.map((ref) => ref.designId),
    ['first'],
  );

  const other = h.turns.beginTurn('child-chat', undefined);
  const childId = h.turns.activeScope('child-chat')?.scopeId;
  assert.equal((await h.call('canvas_read', { scopeId: childId })).code, 'invalid_input');
  other.revoke();
  assert.equal((await h.call('canvas_read', { scopeId: childId })).code, 'invalid_input');
  first.revoke();
  const expired = await h.call('canvas_read', { scopeId: oldId });
  assert.equal(expired.code, 'scope_expired');
  assert.equal(expired.message, 'That request belongs to a turn that already ended.');
});

for (const [ending, refusalCode] of [
  ['settlement', 'scope_expired'],
  ['provider replacement', 'invalid_input'],
] as const)
  test(`a delayed lease-less mutation cannot borrow authority after ${ending}`, async (t) => {
    const h = await harness(t);
    const first = h.turns.beginTurn('chat-one', undefined);
    const oldScopeId = h.turns.activeScope('chat-one')?.scopeId;
    assert.ok(oldScopeId);
    const delivery = deferred();
    const input = { mutationId: 'delayed-create', frames: [frame] };
    const pending = delivery.promise.then(() => h.call('canvas_create', input));
    if (ending === 'settlement') first.revoke();
    else h.turns.endSession('chat-one');
    h.turns.beginTurn('chat-one', undefined);
    delivery.resolve();
    assert.equal((await pending).code, 'invalid_input');
    assert.equal(
      (await h.call('canvas_create', { ...input, scopeId: oldScopeId })).code,
      refusalCode,
    );
    assert.deepEqual(h.workspace.listCanvases(), []);
    assert.equal(h.workspace.attachedCanvasId('chat-one'), null);
  });

test('a frame-scoped turn cannot inspect another frame on the same canvas', async (t) => {
  const h = await harness(t);
  const wholeCanvas = h.turns.beginTurn('chat-one', undefined);
  const created = await h.call('canvas_create', {
    scopeId: (await h.call('canvas_read', {})).scopeId,
    mutationId: 'create-pair',
    frames: [frame, { ...frame, name: 'Other' }],
  });
  assert.ok(created.created);
  const [allowed, other] = created.created.frames;
  wholeCanvas.revoke();
  const scoped = h.turns.beginTurn('chat-one', {
    designs: [{ designId: allowed.designId, revisionId: null }],
    elements: [],
    designSystem: droidexKit,
  });
  const summary = await h.call('canvas_read', {});
  assert.equal(summary.ok, true);
  assert.deepEqual(
    summary.frames?.map((item) => item.designId),
    [allowed.designId],
  );
  assert.equal(
    (
      await h.call('canvas_read', {
        view: 'design',
        designId: other.designId,
        revisionId: 'revision',
      })
    ).code,
    'scope_expired',
  );
  assert.equal(
    (await h.call('canvas_inspect', { designId: other.designId })).code,
    'scope_expired',
  );
  scoped.revoke();
});

test('lost create response retries to the same canvas and invalid source paths have a stable refusal code', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  const input = { scopeId, mutationId: 'create-one', frames: [frame] };
  const first = await h.call('canvas_create', input);
  const retry = await h.call('canvas_create', input);
  assert.equal(first.ok, true);
  assert.deepEqual(retry.created, first.created);
  // Only the create that gave this chat its canvas says so; its retry finds it attached.
  assert.equal(first.chatAttached, true);
  assert.equal(retry.chatAttached, undefined);
  assert.equal(h.workspace.listCanvases().length, 1);
  const designId = first.created?.frames[0].designId;
  assert.ok(designId);
  const invalid = await h.call('canvas_write', {
    scopeId,
    mutationId: 'bad-path',
    designId,
    expectedRevisionId: null,
    files: { '../escape.tsx': 'bad' },
    deletedPaths: [],
  });
  assert.equal(invalid.code, 'invalid_source_path');
  const source =
    'export default function Hey() {\n  return (\n    <h1>\n      Hey\n    </h1>\n  );\n}';
  const written = await h.call('canvas_write', {
    scopeId,
    mutationId: 'write-one',
    designId,
    expectedRevisionId: null,
    files: { 'main.tsx': source },
    deletedPaths: [],
  });
  assert.equal(written.ok, true);
  const revisionId = written.receipt?.revisionId;
  assert.ok(revisionId);
  assert.equal(written.canvasId, first.created?.canvasId);
  const [heading] = instrumentSource({ 'main.tsx': source }, revisionId).elements;
  const read = { view: 'design', designId, revisionId, elementId: heading.elementId };
  const picked = await h.call('canvas_read', read);
  assert.deepEqual(
    [picked.element?.line, picked.element?.endLine, picked.element?.source],
    [3, 5, '    <h1>\n      Hey\n    </h1>'],
  );
  assert.equal((await h.call('canvas_read', { ...read, elementId: 'gone' })).code, 'invalid_input');
  const summary = await h.call('canvas_read', { elementId: heading.elementId });
  assert.equal(summary.code, 'invalid_input');
  assert.equal((await h.call('canvas_inspect', { designId })).ok, true);
  assert.equal(
    (await h.call('canvas_inspect', { designId, kind: 'screenshot' })).code,
    'capture_unavailable',
  );
  assert.equal(
    (
      await h.call('canvas_write', {
        scopeId,
        mutationId: 'conflict',
        designId,
        expectedRevisionId: null,
        files: {},
        deletedPaths: [],
      })
    ).code,
    'revision_conflict',
  );
});

test('canvas_write refuses a tree with no entry and reports its build in the same reply', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  const created = await h.call('canvas_create', { scopeId, mutationId: 'create', frames: [frame] });
  assert.ok(created.created);
  const { canvasId, frames } = created.created;
  const write = (mutationId: string, expectedRevisionId: string | null, source: string) =>
    h.call('canvas_write', {
      scopeId,
      mutationId,
      designId: frames[0].designId,
      expectedRevisionId,
      files: { [mutationId === 'misnamed' ? 'index.tsx' : 'main.tsx']: source },
      deletedPaths: [],
    });

  // The agent learns the entry contract while its call is open, and nothing is stored.
  const misnamed = await write('misnamed', null, 'export default () => <p>Hey</p>');
  assert.equal(misnamed.code, 'invalid_source');
  assert.match(misnamed.message ?? '', /main\.tsx.*index\.tsx/);
  assert.equal(h.workspace.snapshot(canvasId).frames[0].revisionId, null);

  const broken = await write('broken', null, 'export default () => BROKEN');
  assert.equal(broken.build?.status, 'failed');
  assert.deepEqual(broken.build.diagnostics, [
    { code: 'syntax_error', message: 'Unexpected token', file: 'main.tsx', line: 3 },
  ]);
  assert.match(broken.build.next ?? '', /main\.tsx line 3/);

  // A build that compiles can still stop while it renders; the pane says so.
  assert.ok(broken.receipt);
  const throws = await write('throws', broken.receipt.revisionId, 'export default () => THROWS');
  assert.equal(throws.build?.status, 'render_failed');
  assert.deepEqual(throws.build.errors, ['total is not defined']);

  assert.ok(throws.receipt);
  const fixed = await write('fixed', throws.receipt.revisionId, 'export default () => <p>Hey</p>');
  assert.equal(fixed.build?.status, 'ready');
  assert.equal(fixed.build.rendered, true);
  // Under the canvas's default guide rule, straying from the kit is a note beside a ready build.
  assert.equal(fixed.build.designSystem?.diagnostics[0]?.code, 'design_system_unused');
  assert.match(fixed.build.designSystem.next, /strays from the pinned design system/);
  const later = await h.call('canvas_read', { scopeId });
  assert.equal(later.designSystemAdherence, 'guide');
  assert.equal(later.designSystem, undefined, 'only the opening read carries the kit');
  assert.equal(
    (await h.call('canvas_inspect', { designId: frames[0].designId })).build?.status,
    'ready',
  );
});

test('canvas_inspect answers a screenshot with the PNG of the current revision beside its build report', async (t) => {
  const png = CANVAS_PNG.toString('base64');
  const asked: { canvasId: string; designId: string; revisionId: string; aborted: boolean }[] = [];
  const [reached, held] = [deferred(), deferred()];
  const h = await harness(t, undefined, async (canvasId, ref, signal) => {
    asked.push({ canvasId, ...ref, aborted: signal.aborted });
    if (asked.length > 1) {
      reached.resolve();
      await held.promise;
    }
    return png;
  });
  const turn = h.turns.beginTurn('chat-one', undefined);
  const scopeId = (await h.call('canvas_read', {})).scopeId;
  const created = await h.call('canvas_create', { scopeId, mutationId: 'create', frames: [frame] });
  assert.ok(created.created);
  const { canvasId } = created.created;
  const { designId } = created.created.frames[0];
  const written = await h.call('canvas_write', {
    scopeId,
    mutationId: 'write',
    designId,
    expectedRevisionId: null,
    files: { 'main.tsx': 'export default () => <p>Hey</p>' },
    deletedPaths: [],
  });
  assert.ok(written.receipt);
  const { revisionId } = written.receipt;
  const inspect = h.server.tools.find((entry) => entry.name === 'canvas_inspect');
  assert.ok(inspect);

  const [facts, image] = toolContent(await inspect.handler({ designId, kind: 'screenshot' }));
  const reply = JSON.parse(facts.text ?? '') as Reply & { revisionId?: string };
  assert.equal(reply.revisionId, revisionId);
  assert.equal(reply.build?.status, 'ready');
  assert.deepEqual(image, { type: 'image', data: png, mimeType: 'image/png' });
  assert.deepEqual(asked, [{ canvasId, designId, revisionId, aborted: false }]);

  // A capture that settles after its turn ended never reaches the model.
  const expiring = inspect.handler({ designId, kind: 'screenshot' });
  await reached.promise;
  turn.revoke();
  held.resolve();
  const dropped = toolContent(await expiring);
  assert.equal(dropped.length, 1);
  assert.equal(JSON.parse(dropped[0].text ?? '').code, 'scope_expired');
});

test('provider replacement while a write is staged refuses its old lease and leaves the head unchanged', async (t) => {
  const reached = deferred();
  const release = deferred();
  let hold = false;
  const fs = observedFileSystem(async (operation, path) => {
    if (hold && operation === 'open' && path.includes('/manifest.json.') && path.endsWith('.tmp')) {
      hold = false;
      reached.resolve();
      await release.promise;
    }
  });
  const h = await harness(t, fs);
  h.turns.beginTurn('chat-one', undefined);
  const scopeId = (await h.call('canvas_read', {})).scopeId;
  const { canvasId, designId } = await createFrame(h.call, scopeId, 'create-one');
  hold = true;
  const pending = h.call('canvas_write', {
    scopeId,
    mutationId: 'write-stale',
    designId,
    expectedRevisionId: null,
    files: { 'main.tsx': 'export default function Hey(){return <h1>Hey</h1>}' },
    deletedPaths: [],
  });
  await reached.promise;
  h.turns.endSession('chat-one');
  h.turns.beginTurn('chat-one', undefined);
  release.resolve();
  assert.equal((await pending).code, 'scope_expired');
  assert.equal(h.workspace.snapshot(canvasId).frames[0].revisionId, null);
});

test('Canvas create inserts a library item and validates its item id', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  const { canvasId, designId } = await createFrame(h.call, scopeId, 'create-source');
  const files = { 'main.tsx': 'export default function Hey(){return <h1>Hey</h1>}' };
  const written = await h.call('canvas_write', {
    scopeId,
    mutationId: 'write-source',
    designId,
    expectedRevisionId: null,
    files,
    deletedPaths: [],
  });
  assert.ok(written.receipt);

  // A library item the user named inserts through the same tool and schema.
  const ref = { designId, revisionId: written.receipt.revisionId };
  const item = { itemId: 'mcp-hey', name: 'Hey', sourceCanvasId: canvasId, source: ref };
  await saveLibraryItem(item, null, () => h.workspace.copyRevision(canvasId, ref));
  const seeded = (itemId: string) => [{ ...frame, seed: { kind: 'library', itemId } }];
  const inserted = await h.call('canvas_create', {
    scopeId,
    mutationId: 'in',
    frames: seeded('mcp-hey'),
  });
  const copy = inserted.created?.frames[0];
  assert.ok(copy?.revisionId);
  const copyRef = { designId: copy.designId, revisionId: copy.revisionId };
  assert.deepEqual({ ...(await h.workspace.readFiles(canvasId, copyRef)) }, files);
  const refused = await h.call('canvas_create', {
    scopeId,
    mutationId: 'x',
    frames: seeded('../x'),
  });
  assert.equal(refused.code, 'invalid_input');
});

for (const name of ['canvas_write', 'canvas_theme', 'canvas_annotate'] as const) {
  test(`a published ${name} keeps its MCP success after turn revocation`, async (t) => {
    const held = holdManifestWrite('published');
    const h = await harness(t, held.fs);
    h.turns.beginTurn('chat-one', undefined);
    const scopeId = (await h.call('canvas_read', {})).scopeId;
    const { canvasId, designId } = await createFrame(h.call, scopeId, 'initial');
    let revisionId: string | null = null;
    if (name === 'canvas_theme') {
      const written = await h.call('canvas_write', {
        scopeId,
        mutationId: 'source',
        designId,
        expectedRevisionId: null,
        files: { 'main.tsx': 'export default () => <p>Theme</p>' },
        deletedPaths: [],
      });
      assert.ok(written.receipt);
      revisionId = written.receipt.revisionId;
    }
    let input: Record<string, unknown>;
    if (name === 'canvas_write') {
      input = {
        scopeId,
        mutationId: 'published-write',
        designId,
        expectedRevisionId: null,
        files: { 'main.tsx': 'export default () => null' },
        deletedPaths: [],
      };
    } else if (name === 'canvas_theme') {
      input = {
        scopeId,
        operation: 'apply',
        mutationId: 'published-theme',
        designId,
        expectedRevisionId: revisionId,
        ref: { ...droidexKit, mode: 'dark' },
      };
    } else {
      input = {
        scopeId,
        mutationId: 'published-annotate',
        expectedAnnotationsVersion: 0,
        upserts: [noteDraft('ann_note', 0, -200, 'Here')],
        deletes: [],
      };
    }
    held.arm();
    const pending = h.call(name, input);
    await held.reached;
    h.turns.endSession('chat-one');
    const closing = h.workspace.close();
    held.release();
    const result = await pending;
    await closing;
    assert.equal(result.ok, true);
    assert.equal((await h.call(name, input)).code, 'invalid_input');
    const snapshot = h.workspace.snapshot(canvasId);
    if (name === 'canvas_annotate') {
      assert.equal(snapshot.annotations.length, 1);
    } else {
      assert.ok(result.receipt);
      assert.equal(snapshot.frames[0]?.revisionId, result.receipt.revisionId);
      if (name === 'canvas_theme') assert.equal(snapshot.frames[0]?.designSystem.mode, 'dark');
    }
  });
}

test('a source read loses its captured lease while waiting and cannot borrow a replacement', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  const { designId } = await createFrame(h.call, scopeId, 'initial');
  const written = await h.call('canvas_write', {
    scopeId,
    mutationId: 'source',
    designId,
    expectedRevisionId: null,
    files: { 'main.tsx': 'export default () => <h1>READ_SENTINEL</h1>' },
    deletedPaths: [],
  });
  assert.ok(written.receipt);
  const readFiles = h.workspace.readFiles.bind(h.workspace);
  const reached = deferred();
  const released = deferred();
  t.mock.method(h.workspace, 'readFiles', async (...args: Parameters<typeof readFiles>) => {
    const files = await readFiles(...args);
    reached.resolve();
    await released.promise;
    return files;
  });
  const reading = h.call('canvas_read', {
    scopeId,
    view: 'design',
    designId,
    revisionId: written.receipt.revisionId,
  });
  await reached.promise;
  h.turns.endSession('chat-one');
  h.turns.beginTurn('chat-one', undefined);
  released.resolve();
  const reply = await reading;
  assert.equal(reply.code, 'invalid_input');
  assert.equal(reply.ok, false);
  assert.ok(!JSON.stringify(reply).includes('READ_SENTINEL'));
});

test('MCP theme apply validates token mapping before publication and preserves retry receipts', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  const { canvasId, designId } = await createFrame(h.call, scopeId, 'theme-frame');
  const write = (mutationId: string, expectedRevisionId: string | null, text: string) =>
    h.call('canvas_write', {
      scopeId,
      mutationId,
      designId,
      expectedRevisionId,
      files: { 'main.tsx': text },
      deletedPaths: [],
    });
  const source = await write(
    'theme-source',
    null,
    'export default function App(){return <p style={{color:"var(--ds-missing)"}}>Hey</p>}',
  );
  assert.ok(source.receipt);
  const input = {
    scopeId,
    operation: 'apply',
    mutationId: 'apply-kit',
    designId,
    expectedRevisionId: source.receipt.revisionId,
    ref: { id: 'auto', version: 1, mode: 'dark' },
  };
  const before = h.workspace.snapshot(canvasId);
  assert.equal((await h.call('canvas_theme', input)).code, 'invalid_source');
  assert.deepEqual(h.workspace.snapshot(canvasId), before);
  const fixed = await write(
    'theme-fix',
    source.receipt.revisionId,
    'export default function App(){return <p>Hey</p>}',
  );
  assert.ok(fixed.receipt);
  input.expectedRevisionId = fixed.receipt.revisionId;
  const applied = await h.call('canvas_theme', input);
  assert.equal(applied.ok, true);
  assert.ok(applied.receipt);
  assert.deepEqual(h.workspace.snapshot(canvasId).frames[0].designSystem, input.ref);
  assert.equal(
    (
      await write(
        'theme-later',
        applied.receipt.revisionId,
        'export default function App(){return <p>Later</p>}',
      )
    ).ok,
    true,
  );
  const after = h.workspace.snapshot(canvasId);
  assert.deepEqual((await h.call('canvas_theme', input)).receipt, applied.receipt);
  assert.deepEqual(h.workspace.snapshot(canvasId), after);
});

test('a delayed theme validation refusal cannot disclose source after its turn is replaced', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  const { canvasId, designId } = await createFrame(h.call, scopeId, 'validation-frame');
  const source = await h.call('canvas_write', {
    scopeId,
    mutationId: 'validation-source',
    designId,
    expectedRevisionId: null,
    files: {
      'main.tsx': 'export default () => <p style={{color:"var(--SOURCE_SENTINEL)"}}>Hey</p>',
    },
    deletedPaths: [],
  });
  assert.ok(source.receipt);
  const before = h.workspace.snapshot(canvasId);
  const reached = deferred();
  const release = deferred();
  const write = h.workspace.write.bind(h.workspace);
  t.mock.method(h.workspace, 'write', (...[scope, input, options]: Parameters<typeof write>) => {
    assert.ok(options?.validateSource);
    const validateSource = options.validateSource;
    return write(scope, input, {
      ...options,
      validateSource: async (files) => {
        try {
          await validateSource(files);
        } finally {
          reached.resolve();
          await release.promise;
        }
      },
    });
  });
  const applying = h.call('canvas_theme', {
    scopeId,
    operation: 'apply',
    mutationId: 'validation-apply',
    designId,
    expectedRevisionId: source.receipt.revisionId,
    ref: { ...droidexKit, mode: 'dark' },
  });
  await reached.promise;
  h.turns.endSession('chat-one');
  h.turns.beginTurn('chat-one', undefined);
  release.resolve();
  const reply = await applying;
  assert.equal(reply.ok, false);
  assert.equal(reply.code, 'invalid_input');
  assert.ok(!JSON.stringify(reply).includes('SOURCE_SENTINEL'));
  assert.deepEqual(h.workspace.snapshot(canvasId), before);
});

test('a read shows the user’s note by its frame, and canvas_annotate keeps it read-only', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  const { canvasId, designId } = await createFrame(h.call, scopeId, 'initial');
  // A pane annotate runs under the request scope the bridge registers, as here.
  const pane = userScopeFor(canvasId, 'chat-one');
  h.scopes.register(pane);
  await h.workspace.annotations.annotate(pane, {
    mutationId: 'user-note',
    expectedAnnotationsVersion: 0,
    upserts: [noteDraft('ann_user', 0, 560, 'Taller')],
    deletes: [],
  });
  const read = await h.call('canvas_read', { scopeId });
  assert.equal(read.annotationsVersion, 1);
  assert.deepEqual(
    read.annotations?.map(({ author, near }) => ({ author, near })),
    [{ author: 'user', near: designId }],
  );
  const refused = await h.call('canvas_annotate', {
    scopeId,
    mutationId: 'agent-delete',
    expectedAnnotationsVersion: 1,
    upserts: [],
    deletes: ['ann_user'],
  });
  assert.equal(refused.code, 'invalid_input');
  assert.match(refused.message ?? '', /read-only to you: ann_user/);
});

test('canvas_inspect shows frames to compare beside the first, and names any it cannot see', async (t) => {
  const png = CANVAS_PNG.toString('base64');
  let blocked = '';
  const h = await harness(t, undefined, (_canvasId, ref) => {
    if (ref.designId === blocked)
      return Promise.reject(canvasError('capture_unavailable', 'Not on show.'));
    return Promise.resolve(png);
  });
  h.turns.beginTurn('chat-one', undefined);
  const scopeId = (await h.call('canvas_read', {})).scopeId;
  const created = await h.call('canvas_create', {
    scopeId,
    mutationId: 'create',
    frames: [frame, { ...frame, name: 'Two' }, { ...frame, name: 'Three' }],
  });
  assert.ok(created.created);
  const [first, second, third] = created.created.frames.map((entry) => entry.designId);
  for (const designId of [first, second, third]) {
    const written = await h.call('canvas_write', {
      scopeId,
      mutationId: `write-${designId}`,
      designId,
      expectedRevisionId: null,
      files: { 'main.tsx': 'export default () => <p>Hey</p>' },
      deletedPaths: [],
    });
    assert.ok(written.receipt);
  }
  blocked = third;
  const inspect = h.server.tools.find((entry) => entry.name === 'canvas_inspect');
  assert.ok(inspect);

  const content = toolContent(
    await inspect.handler({ designId: first, kind: 'screenshot', compareWith: [second, third] }),
  );
  assert.equal(content.length, 3);
  const reply = JSON.parse(content[0].text ?? '') as {
    image: number;
    compared: { designId: string; image?: number; unavailable?: string }[];
  };
  assert.equal(reply.image, 1);
  assert.deepEqual(
    reply.compared.map(({ designId, image, unavailable }) => ({ designId, image, unavailable })),
    [
      { designId: second, image: 2, unavailable: undefined },
      { designId: third, image: undefined, unavailable: 'Not on show.' },
    ],
  );

  const refused = await h.call('canvas_inspect', { designId: first, compareWith: [second] });
  assert.equal(refused.code, 'invalid_input');
});
