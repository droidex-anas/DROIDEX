import assert from 'node:assert/strict';
import test from 'node:test';
import { createReviewPreviewRequest } from './reviewPreview';
import type { FilePreviewPayload } from './desktopContract';

function deferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  let reject: ((error: Error) => void) | undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    promise,
    resolve(value: T) {
      assert.ok(resolve);
      resolve(value);
    },
    reject(error: Error) {
      assert.ok(reject);
      reject(error);
    },
  };
}

function textPreview(text: string): FilePreviewPayload {
  return {
    category: 'text',
    totalSize: text.length,
    ctimeMs: 0,
    sizeCapBytes: 100,
    previewable: true,
    text,
    path: { root: '/repo', relative: 'file.ts' },
  };
}

for (const action of ['Close', 'jumpTo']) {
  test(`${action} synchronously cancels a detached preview before its read settles`, async () => {
    const read = deferred<FilePreviewPayload>();
    const started = deferred<void>();
    const results: unknown[] = [];
    const request = createReviewPreviewRequest({
      authorizeRoot: async () => 'workspace-token',
      readPreview: async () => {
        started.resolve();
        return read.promise;
      },
    });
    const pending = request.load('/repo', 'file.ts', (result) => results.push(result));
    await started.promise;
    request.cancel(); // Both handlers invalidate synchronously before clearing React state.
    read.resolve(textPreview('late content'));
    await pending;
    assert.deepEqual(results, []);
  });
}

test('cancelled authorization never starts a read and stale errors never surface', async () => {
  const access = deferred<string>();
  let reads = 0;
  const results: unknown[] = [];
  const request = createReviewPreviewRequest({
    authorizeRoot: () => access.promise,
    readPreview: async () => {
      reads += 1;
      return textPreview('content');
    },
  });
  const pending = request.load('/repo', 'file.ts', (result) => results.push(result));
  request.cancel();
  access.reject(new Error('late denial'));
  await pending;
  assert.equal(reads, 0);
  assert.deepEqual(results, []);
});

test('a replacement preview wins over an earlier deferred read', async () => {
  const first = deferred<FilePreviewPayload>();
  const started = deferred<void>();
  const results: unknown[] = [];
  const request = createReviewPreviewRequest({
    authorizeRoot: async () => 'workspace-token',
    readPreview: async (_token, path) => {
      if (path === 'first.ts') {
        started.resolve();
        return first.promise;
      }
      return textPreview('second');
    },
  });
  const pending = request.load('/repo', 'first.ts', (result) => results.push(result));
  await started.promise;
  await request.load('/repo', 'second.ts', (result) => results.push(result));
  first.resolve(textPreview('first'));
  await pending;
  assert.deepEqual(results, [{ preview: textPreview('second'), root: '/repo' }]);
});

test('non-text previews pass through for the renderer to present', async () => {
  const payload: FilePreviewPayload = {
    category: 'image',
    totalSize: 3,
    ctimeMs: 0,
    sizeCapBytes: 100,
    previewable: true,
    encoding: 'binary',
    data: new Uint8Array([1, 2, 3]),
    path: { root: '/repo', relative: 'image.png' },
  };
  const results: unknown[] = [];
  const request = createReviewPreviewRequest({
    authorizeRoot: async () => 'workspace-token',
    readPreview: async () => payload,
  });
  await request.load('/repo', 'image.png', (result) => results.push(result));
  assert.deepEqual(results, [{ preview: payload, root: '/repo' }]);
});

test('a missing cwd-relative file falls back to the repository root', async () => {
  const roots: string[] = [];
  const results: unknown[] = [];
  const request = createReviewPreviewRequest({
    authorizeRoot: async (root) => {
      roots.push(root);
      return `${root}-token`;
    },
    readPreview: async (token) => {
      if (token === '/repo/web-token') {
        throw new Error("ENOENT: no such file or directory, open '/repo/web/assets/logo.png'");
      }
      return textPreview('repository file');
    },
  });
  await request.load('/repo/web', 'assets/logo.png', (result) => results.push(result), '/repo');
  assert.deepEqual(roots, ['/repo/web', '/repo']);
  assert.deepEqual(results, [{ preview: textPreview('repository file'), root: '/repo' }]);
});

test('authorization failures do not fall through to another workspace prompt', async () => {
  const roots: string[] = [];
  const results: unknown[] = [];
  const request = createReviewPreviewRequest({
    authorizeRoot: async (root) => {
      roots.push(root);
      throw new Error('Files access was not authorized.');
    },
    readPreview: async () => textPreview('unreachable'),
  });
  await request.load('/repo/web', 'assets/logo.png', (result) => results.push(result), '/repo');
  assert.deepEqual(roots, ['/repo/web']);
  assert.deepEqual(results, [{ error: 'Files access was not authorized.' }]);
});

test('a file outside the workspace is read on its own and never requests Files access', async () => {
  let authorizations = 0;
  const results: unknown[] = [];
  const request = createReviewPreviewRequest({
    authorizeRoot: async () => {
      authorizations += 1;
      return 'workspace-token';
    },
    readPreview: async () => {
      throw new Error('symlink escapes root');
    },
    readOutside: async (path) => textPreview(path),
  });
  await request.load('/repo', '/outside/file.ts', (result) => results.push(result));
  assert.equal(authorizations, 0);
  await request.load('/repo', 'file.ts', (result) => results.push(result));
  assert.deepEqual(results, [
    { preview: textPreview('/outside/file.ts'), root: null },
    { error: 'symlink escapes root' },
  ]);
});

test('a bare file name opens the workspace file that ends with it', async () => {
  const reads: string[] = [];
  const results: unknown[] = [];
  const request = createReviewPreviewRequest({
    authorizeRoot: async () => 'workspace-token',
    readPreview: async (_token, relative) => {
      reads.push(relative);
      if (!relative.includes('/')) throw new Error('ENOENT: no such file');
      return { category: 'text', totalSize: 1, content: 'x' } as unknown as FilePreviewPayload;
    },
    listWorkspaceFiles: async () => ['src/Composer.tsx', 'src/composer/Composer.test.tsx'],
  });
  await request.load('/repo', 'Composer.test.tsx', (result) => results.push(result));
  assert.deepEqual(reads, ['Composer.test.tsx', 'src/composer/Composer.test.tsx']);
  assert.equal(results.length, 1);
  assert.ok(!('error' in (results[0] as object)));

  await request.load('/repo', 'Missing.tsx', (result) => results.push(result));
  assert.deepEqual(results[1], { error: 'Could not find Missing.tsx.' });
});
