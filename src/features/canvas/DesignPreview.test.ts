import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PreviewGuestFrame } from './DesignPreview';

const CANVAS = 'cv_01';

test('a mounted fallback says the latest change did not build, over the older revision', () => {
  const markup = renderToStaticMarkup(
    createElement(PreviewGuestFrame, {
      canvasId: CANVAS,
      designId: 'dsg_hey',
      revisionId: 'rev_01',
      showingRevisionId: 'rev_01',
      html: '<!doctype html><body>x</body>',
      diagnostics: [{ code: 'syntax_error', message: 'Unexpected token' }],
      reportPreview: () => undefined,
      onResize: undefined,
    }),
  );

  // Spec §5: the frame labels the older working preview it is showing.
  assert.match(markup, /Latest change didn’t build/);
  assert.match(markup, /Showing the last version that built/);
  assert.match(markup, /Unexpected token/);
  // The frame's own revision is not a fallback, so it is not labelled.
  assert.equal(
    renderToStaticMarkup(
      createElement(PreviewGuestFrame, {
        canvasId: CANVAS,
        designId: 'dsg_hey',
        revisionId: 'rev_02',
        showingRevisionId: null,
        html: '<!doctype html><body>x</body>',
        diagnostics: [],
        reportPreview: () => undefined,
        onResize: undefined,
      }),
    ).includes('Latest change'),
    false,
  );
});

test('a host with no preview source says previews are laptop-only', () => {
  // A Remote browser has no canvasPreviewUrl, so its preview sheet must not
  // read as loading forever.
  Reflect.deleteProperty(globalThis, 'window');
  const markup = renderToStaticMarkup(
    createElement(PreviewGuestFrame, {
      canvasId: CANVAS,
      designId: 'dsg_hey',
      revisionId: 'rev_02',
      showingRevisionId: null,
      html: '<!doctype html><body>x</body>',
      diagnostics: [],
      reportPreview: () => undefined,
      onResize: undefined,
    }),
  );

  assert.match(markup, /Live previews are only available on your laptop\./);
  assert.doesNotMatch(markup, /Loading this preview/);
});
