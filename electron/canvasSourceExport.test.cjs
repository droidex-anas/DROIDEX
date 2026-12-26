const assert = require('node:assert/strict');
const test = require('node:test');
const { createCanvasSourceExport, createDesignSystemExport } = require('./canvasSourceExport.cjs');

const validRequest = {
  canvasId: 'canvas_1',
  ref: { designId: 'design_1', revisionId: 'revision_1' },
};

test('refuses malformed Canvas source export requests before opening the chooser', async () => {
  let chooserCalls = 0;
  const exportSource = createCanvasSourceExport({
    chooseDirectory: async () => {
      chooserCalls += 1;
      return { canceled: false, filePaths: ['/tmp/export'] };
    },
    getBridgeInfo: async () => ({ port: 1234 }),
    exportToken: () => 'host-token',
    fetchRequest: async () => new Response(JSON.stringify({ filesWritten: 1 })),
  });

  for (const input of [
    null,
    { ...validRequest, canvasId: 123 },
    { ...validRequest, canvasId: '../escape' },
    { ...validRequest, ref: { ...validRequest.ref, revisionId: '' } },
    { ...validRequest, extra: true },
  ]) {
    assert.deepEqual(await exportSource(input), {
      ok: false,
      code: 'invalid_input',
      message: 'Choose a Canvas revision to export.',
    });
  }
  assert.equal(chooserCalls, 0);
  assert.deepEqual(await exportSource(validRequest), {
    ok: true,
    filesWritten: 1,
    directory: '/tmp/export',
  });
  assert.equal(chooserCalls, 1);
});

test('an export to project posts its folder without opening the chooser', async () => {
  let chooserCalls = 0;
  const posted = [];
  const exportSource = createCanvasSourceExport({
    chooseDirectory: async () => {
      chooserCalls += 1;
      return { canceled: false, filePaths: ['/tmp/export'] };
    },
    getBridgeInfo: async () => ({ port: 1234 }),
    exportToken: () => 'host-token',
    fetchRequest: async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ filesWritten: 3 }));
    },
  });
  const project = { appSessionId: 'chat_1', folder: 'design/hey' };
  const requestId = 'export_1';

  for (const input of [
    { ...validRequest, project: { ...project, folder: '' }, requestId },
    { ...validRequest, project: { ...project, extra: true }, requestId },
    { ...validRequest, project, requestId: '../escape' },
    { ...validRequest, project, requestId, destinationDirectory: '/tmp/export' },
  ]) {
    assert.equal((await exportSource(input)).code, 'invalid_input');
  }
  assert.deepEqual(await exportSource({ ...validRequest, project, requestId }), {
    ok: true,
    filesWritten: 3,
  });
  assert.equal(chooserCalls, 0);
  assert.deepEqual(posted, [{ ...validRequest, project }]);
});

test('cancelling an export to project aborts its request and answers cancelled', async () => {
  const posted = Promise.withResolvers();
  const exportSource = createCanvasSourceExport({
    chooseDirectory: async () => assert.fail('An export to project opens no chooser.'),
    getBridgeInfo: async () => ({ port: 1234 }),
    exportToken: () => 'host-token',
    fetchRequest: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
        posted.resolve();
      }),
  });
  const request = {
    ...validRequest,
    project: { appSessionId: 'chat_1', folder: 'design/hey' },
    requestId: 'export_1',
  };

  const running = exportSource(request);
  await posted.promise;
  // One request ID names one export, so a second with it is refused while the first runs.
  assert.equal((await exportSource(request)).code, 'invalid_input');
  exportSource.cancel('export_1');
  assert.deepEqual(await running, { ok: false, cancelled: true });
});

test('a design system export names only a kit version, and posts to its own route', async () => {
  let chooserCalls = 0;
  const posted = [];
  const exportKit = createDesignSystemExport({
    chooseDirectory: async () => {
      chooserCalls += 1;
      return { canceled: false, filePaths: ['/tmp/kit'] };
    },
    getBridgeInfo: async () => ({ port: 1234 }),
    exportToken: () => 'host-token',
    fetchRequest: async (url, init) => {
      posted.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ filesWritten: 7 }));
    },
  });

  for (const input of [
    null,
    { ref: { id: 'droidex' } },
    { ref: { id: '../escape', version: 1 } },
    { ref: { id: 'droidex', version: 1 }, destinationDirectory: '/elsewhere' },
  ]) {
    assert.deepEqual(await exportKit(input), {
      ok: false,
      code: 'invalid_input',
      message: 'Choose a design system to export.',
    });
  }
  assert.equal(chooserCalls, 0);
  assert.deepEqual(await exportKit({ ref: { id: 'droidex', version: 1 } }), {
    ok: true,
    filesWritten: 7,
    directory: '/tmp/kit',
  });
  assert.deepEqual(posted, [
    {
      url: 'http://127.0.0.1:1234/canvas/design-system-export',
      body: { ref: { id: 'droidex', version: 1 }, destinationDirectory: '/tmp/kit' },
    },
  ]);
});
