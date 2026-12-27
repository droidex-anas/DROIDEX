import assert from 'node:assert/strict';
import test from 'node:test';
import type { z } from 'zod/v3';

import type * as Contract from '@droidex/protocol';
import type { Annotation } from '@droidex/protocol';
import {
  isCanvasEvent,
  reorderFramesInputSchema,
  writeFilesInputSchema,
} from '@droidex/protocol/wire';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// JSON fixtures for the wire contract and the boundary parsers.
type WireFixtures = {
  createCanvasResult: Contract.CreateCanvasResult;
  createResult: Contract.CreateFramesResult;
  write: Contract.WriteFilesInput;
  snapshot: Contract.CanvasSnapshot;
  change: Contract.CanvasChange;
  summary: Contract.CanvasSummary;
  receipt: Contract.WriteReceipt;
  event: Contract.CanvasEvent;
};

const designSystem: Contract.DesignSystemRef = { id: 'droidex', version: 3, mode: 'dark' };

const sketch: Annotation = {
  id: 'ann_sketch',
  kind: 'path',
  color: 'ink',
  points: [
    { x: 12.5, y: 40 },
    { x: 300, y: 44.2 },
  ],
  author: { kind: 'agent', chatId: 'app_session_01' },
  createdAt: 1_767_225_600_000,
  updatedAt: 1_767_225_600_500,
};

const hey = {
  designId: 'dsg_hey',
  name: 'Hey',
  rect: { x: 0, y: 0, width: 720, height: 720 },
  designSystem,
  variantOf: null,
  seededRevisionId: null,
  hidden: false,
};

const wire: WireFixtures = {
  createCanvasResult: { canvasId: 'cv_01', attachedCanvasId: 'cv_02' },
  createResult: {
    canvasId: 'cv_01',
    frames: [
      {
        ...hey,
        layoutVersion: 0,
        manifestVersion: 0,
        revisionId: null,
        build: { status: 'pending', generation: 0 },
      },
    ],
  },
  write: {
    mutationId: 'write-hey',
    designId: 'dsg_hey',
    expectedRevisionId: null,
    files: {
      'main.tsx': 'export default function Hey() {\n  return <h1>Hey</h1>;\n}\n',
      'ui/Cta.tsx': 'export const Cta = () => <button type="button">Get started</button>;\n',
    },
    deletedPaths: ['ui/Legacy.tsx'],
    designSystem,
  },
  snapshot: {
    canvasId: 'cv_01',
    sequence: 7,
    annotationsVersion: 3,
    annotations: [sketch],
    frames: [
      {
        ...hey,
        layoutVersion: 2,
        manifestVersion: 2,
        revisionId: 'rev_02',
        build: {
          status: 'ready',
          revisionId: 'rev_02',
          artifactId: 'art_02',
          elements: [],
          outline: { nodes: [], truncated: false },
          diagnostics: [],
          generation: 1,
        },
      },
      {
        designId: 'dsg_reserved',
        name: 'Cards',
        rect: { x: 760, y: 0, width: 720, height: 720 },
        layoutVersion: 1,
        manifestVersion: 1,
        revisionId: null,
        designSystem,
        variantOf: null,
        seededRevisionId: null,
        hidden: false,
        build: { status: 'pending', generation: 0 },
      },
    ],
  },
  change: {
    canvasId: 'cv_01',
    sequence: 8,
    frames: [{ ...hey, layoutVersion: 2, manifestVersion: 2, revisionId: 'rev_03' }],
    builds: [
      {
        designId: 'dsg_hey',
        build: {
          status: 'failed',
          generation: 2,
          revisionId: 'rev_03',
          diagnostics: [
            {
              code: 'unsupported_import',
              message: 'Import "lodash" is not available.',
              file: 'main.tsx',
              line: 1,
              column: 8,
            },
          ],
          lastWorkingRevisionId: 'rev_02',
        },
      },
    ],
    removedDesignIds: ['dsg_reserved'],
  },
  summary: {
    canvasId: 'cv_01',
    name: 'Components',
    updatedAt: 1_767_225_600_000,
    designCount: 2,
    attachedAppSessionIds: ['app_session_01', 'app_session_02'],
    designSystemAdherence: 'guide',
  },
  receipt: { designId: 'dsg_hey', revisionId: 'rev_03', sequence: 8 },
  event: {
    type: 'canvas.result',
    requestId: 'req_01',
    ok: false,
    error: { code: 'scope_expired', message: 'This chat is not attached to that canvas.' },
  },
};

test('every serialized event the sidecar emits passes the renderer validator', () => {
  const summaries = [wire.summary];
  const events: Contract.CanvasEvent[] = [
    { type: 'canvas.result', requestId: 'req_01', ok: true, reply: { kind: 'ok' } },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'summaries', summaries },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'attachment', canvasId: 'cv_01' },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'attachment', canvasId: null },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'canvasCreated', ...wire.createCanvasResult },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'canvasCreated', canvasId: 'cv_01', attachedCanvasId: null },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'created', created: wire.createResult },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'written', receipt: wire.receipt },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'edited', receipt: wire.receipt, landed: '0123456789abcdef' },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'arranged', change: wire.change },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'removed', undoId: 'undo_01' },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'undone', change: wire.change },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'renamed', change: wire.change },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'hiddenSet', change: wire.change },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'reordered', change: { ...wire.change, frames: [], order: ['dsg_hey'] } },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: {
        kind: 'annotated',
        change: {
          canvasId: 'cv_01',
          sequence: 9,
          frames: [],
          builds: [],
          removedDesignIds: [],
          annotations: { version: 4, upserted: [sketch], removedIds: ['ann_old'] },
        },
      },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: false,
      error: {
        code: 'layout_conflict',
        message: 'Move the occupant.',
        currentRect: { x: 0, y: 0, width: 720, height: 720 },
      },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: {
        kind: 'artifact',
        artifact: { artifactId: 'a'.repeat(64), html: '<!doctype html><body>Hey</body>' },
      },
    },
    {
      type: 'canvas.result',
      requestId: 'req_01',
      ok: true,
      reply: { kind: 'artifact', artifact: null },
    },
    wire.event,
    {
      type: 'canvas.result',
      requestId: 'req_02',
      ok: false,
      error: { code: 'unknown_chat', message: 'Open a saved chat and try again.' },
    },
    {
      type: 'canvas.result',
      requestId: 'req_02',
      ok: false,
      error: { code: 'stale_revision', message: 'Reselect the element.' },
    },
    { type: 'canvas.snapshot', requestId: 'req_01', snapshot: wire.snapshot },
    { type: 'canvas.summaries', summaries },
    { type: 'canvas.change', change: wire.change },
    {
      type: 'canvas.captureRequest',
      captureId: '0b6b9f3e-7c1d-4f43-9a5e-2f1c8d4e6a70',
      canvasId: 'cv_01',
      designId: 'dsg_01',
      revisionId: 'rev_01',
      image: { format: 'png', scale: 3 },
    },
    {
      type: 'canvas.captureRequest',
      captureId: '0b6b9f3e-7c1d-4f43-9a5e-2f1c8d4e6a71',
      canvasId: 'cv_01',
      designId: 'dsg_01',
      revisionId: 'rev_01',
      image: { format: 'svg' },
    },
  ];
  // Types agreeing is not enough: the two runtime bounds have to agree too, or
  // a reply the sidecar accepts arrives as an event the renderer throws away.
  for (const event of events) {
    const serialized: unknown = JSON.parse(JSON.stringify(event));
    assert.ok(isRecord(serialized) && isCanvasEvent(serialized), `rejected ${event.type}`);
  }
  assert.equal(isCanvasEvent({ ...events.at(-1), image: { format: 'png', scale: 4 } }), false);
  const reordered = (order: string[]) => ({
    type: 'canvas.change',
    change: { ...wire.change, order },
  });
  assert.ok(isCanvasEvent(reordered(['dsg_a', 'dsg_b'])));
  assert.equal(isCanvasEvent(reordered(['dsg_a', 'dsg_a'])), false);
  // The renderer's half of the one correlation bound; canvasBridge.test.ts
  // holds the sidecar to the same length through the dispatch boundary.
  assert.ok(isCanvasEvent({ ...wire.event, requestId: 'r'.repeat(128) }));
  assert.equal(isCanvasEvent({ ...wire.event, requestId: 'r'.repeat(129) }), false);
});

test('a reorder names each frame once', () => {
  assert.match(
    rejection(reorderFramesInputSchema, { mutationId: 'reorder', designIds: ['dsg_a', 'dsg_a'] }),
    /each frame once/,
  );
});

test('write rejects escaping, absolute, backslash and case-colliding paths', () => {
  for (const path of ['../x.tsx', '/abs.tsx', 'a\\b.tsx']) {
    assert.match(
      rejection(writeFilesInputSchema, writeWith({ files: { [path]: 'x' } })),
      /relative/,
    );
  }
  assert.match(
    rejection(writeFilesInputSchema, writeWith({ files: { 'main.tsx': 'x', 'MAIN.tsx': 'y' } })),
    /ignoring case/,
  );
  // Two spellings of one folder address one directory on disk, so the write
  // has to be refused here rather than failing halfway through the revision.
  assert.match(
    rejection(writeFilesInputSchema, writeWith({ files: { 'ui/A.tsx': 'x', 'UI/B.tsx': 'y' } })),
    /folders must be distinct/,
  );
  assert.match(
    rejection(
      writeFilesInputSchema,
      writeWith({ files: { 'main.tsx': 'x' }, deletedPaths: ['main.tsx'] }),
    ),
    /cannot also be written/,
  );
  // A rename by case and Unicode form alone deletes one spelling and writes the other.
  const rename = writeWith({ files: { 'café.tsx': 'x' }, deletedPaths: ['Café.tsx'] });
  assert.equal(writeFilesInputSchema.safeParse(rename).success, true);
});

test('write rejects a path an object-keyed source tree would lose', () => {
  // Only a parsed payload can carry an own `__proto__` key; Zod's record drops
  // it, so without this rule an accepted write silently loses that file.
  const payload: unknown = JSON.parse(
    '{"mutationId":"write-hey","designId":"dsg_hey","expectedRevisionId":null,' +
      '"files":{"__proto__":"source"},"deletedPaths":[]}',
  );
  assert.match(rejection(writeFilesInputSchema, payload), /__proto__, constructor or prototype/);
});

test('write rejects paths the filesystem would merge by Unicode form or surrogate', () => {
  assert.match(
    rejection(writeFilesInputSchema, writeWith({ files: { 'café.tsx': 'x', 'café.tsx': 'y' } })),
    /Unicode normalization/,
  );
  // Both lone surrogates encode to the same UTF-8 bytes, so both are refused.
  assert.match(
    rejection(
      writeFilesInputSchema,
      writeWith({ files: { '\ud800.tsx': 'x', '\ud801.tsx': 'y' } }),
    ),
    /relative/,
  );
  // U+0085 is a C1 control character: invisible, and legal in neither a path
  // nor a frame name.
  assert.match(
    rejection(writeFilesInputSchema, writeWith({ files: { 'a\u0085.tsx': 'x' } })),
    /relative/,
  );
});

function writeWith(patch: Partial<Contract.WriteFilesInput>): unknown {
  return { ...wire.write, deletedPaths: [], ...patch };
}

function rejection(schema: z.ZodTypeAny, input: unknown): string {
  const result = schema.safeParse(input);
  if (result.success) assert.fail('The boundary accepted an input it must reject.');
  return result.error.issues.map((issue) => issue.message).join(' | ');
}
