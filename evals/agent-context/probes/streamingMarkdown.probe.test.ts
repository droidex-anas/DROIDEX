import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { Markdown } from '../../../src/components/Markdown';
import { StreamingMarkdown } from '../../../src/components/StreamingMarkdown';

function canonical(source: string): string {
  return renderToStaticMarkup(createElement(Markdown, {}, source));
}

function streaming(source: string): string {
  return renderToStaticMarkup(createElement(StreamingMarkdown, { source, live: true }));
}

function compact(html: string): string {
  return html.replace(/>\s+</g, '><');
}

test('hidden probe: nested streaming reference definitions match canonical rendering', () => {
  const sources = [
    'See [the docs][docs].\n\n> [docs]: https://example.com/docs',
    'See [the docs][docs].\n\n- [docs]: https://example.com/docs',
    'Check the note.[^1]\n\n> [^1]: The footnote text.',
    'Check the note.[^1]\n\n- [^1]: The footnote text.',
    'Nested [link][x].\n\n> > [x]: https://example.com/nested',
    'Nested [link][x].\n\n1. [x]: https://example.com/ordered',
    'Indented [link][x].\n\n-   [x]: https://example.com/indented',
    'Plain [link][x] still works.\n\n[x]: https://example.com/plain',
    '[missing] remains ordinary text without a definition.',
  ];
  for (const source of sources) {
    assert.equal(compact(streaming(source)), compact(canonical(source)), source);
  }
});
