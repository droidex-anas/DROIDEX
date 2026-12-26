import assert from 'node:assert/strict';
import test from 'node:test';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfDocumentForPreview } from '../../lib/filePreview';

test('PDF loading does not create a task after the preview is cancelled', async () => {
  let resolveLibrary:
    | ((library: { getDocument: () => PDFDocumentLoadingTask }) => void)
    | undefined;
  const library = new Promise<{ getDocument: () => PDFDocumentLoadingTask }>((resolve) => {
    resolveLibrary = resolve;
  });
  let cancelled = false;
  let getDocumentCalled = false;
  const loading = loadPdfDocumentForPreview(
    () => library,
    new Uint8Array([1, 2, 3]),
    () => cancelled,
    () => {},
  );

  cancelled = true;
  resolveLibrary?.({
    getDocument: () => {
      getDocumentCalled = true;
      throw new Error('should not create a loading task');
    },
  });

  assert.equal(await loading, null);
  assert.equal(getDocumentCalled, false);
});

test('PDF loading leaves teardown to its owner when cancellation wins the race', async () => {
  let resolveDocument: ((document: PDFDocumentProxy) => void) | undefined;
  const document = { numPages: 1 } as PDFDocumentProxy;
  const documentPromise = new Promise<PDFDocumentProxy>((resolve) => {
    resolveDocument = resolve;
  });
  let destroyed = 0;
  const loadingTask = {
    promise: documentPromise,
    destroy: async () => {
      destroyed += 1;
    },
  } as PDFDocumentLoadingTask;
  let cancelled = false;
  const loading = loadPdfDocumentForPreview(
    async () => ({ getDocument: () => loadingTask }),
    new Uint8Array([1, 2, 3]),
    () => cancelled,
    () => {},
  );

  await Promise.resolve();
  cancelled = true;
  resolveDocument?.(document);

  assert.equal(await loading, null);
  assert.equal(destroyed, 0);
});

test('PDF loading disables JavaScript evaluation', async () => {
  const document = { numPages: 1 } as PDFDocumentProxy;
  const loadingTask = {
    promise: Promise.resolve(document),
    destroy: async () => {},
  } as PDFDocumentLoadingTask;
  let options: { data: Uint8Array; isEvalSupported: boolean } | undefined;

  const result = await loadPdfDocumentForPreview(
    async () => ({
      getDocument: (input) => {
        options = input;
        return loadingTask;
      },
    }),
    new Uint8Array([1, 2, 3]),
    () => false,
    () => {},
  );

  assert.equal(result, document);
  assert.equal(options?.isEvalSupported, false);
});
