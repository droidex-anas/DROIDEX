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

test('authorization failures do not fall through to another workspace prompt', async () => {
  const roots: string[] = [];
  const results: unknown[] = [];
  const request = createReviewPreviewRequest({
    authorizeRoot: async (root) => {
      roots.push(root);
      throw new Error(
        "Error invoking remote method 'files-authorize': Error: Files access was not authorized.",
      );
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
