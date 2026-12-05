import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { Markdown } from './Markdown';
import { StreamingMarkdown } from './StreamingMarkdown';
import {
  ingestStreamingMarkdown,
  mayHaveMarkdownReferenceDefinitions,
} from '../lib/streamingMarkdown';

function canonical(source: string, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(createElement(Markdown, extra, source));
}

function settled(source: string, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(createElement(StreamingMarkdown, { source, live: false, ...extra }));
}

function streaming(source: string, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(createElement(StreamingMarkdown, { source, live: true, ...extra }));
}

function assertSettledMatchesCanonical(source: string, extra: Record<string, unknown> = {}): void {
  // Each mounted sandbox gets its own token, including identical historical rows.
  const withoutBridgeToken = (html: string) =>
    html.replace(/const bridgeToken = &quot;[^&]+&quot;/g, 'const bridgeToken = [token];');
  assert.equal(
    withoutBridgeToken(settled(source, extra)),
    withoutBridgeToken(canonical(source, extra)),
  );
}

function markupWithoutInterTagSpace(html: string): string {
  return html.replace(/>\s+</g, '><');
}

const PARAGRAPHS = ['First paragraph.', '', 'Second paragraph.', '', 'Third stays open'].join('\n');

const LISTS = ['- alpha', '- beta', '', '# After list', '', 'Tail'].join('\n');

const TABLE = ['| a | b |', '| --- | --- |', '| 1 | 2 |', '', 'Done.'].join('\n');

const NESTED_FENCE = [
  '````markdown',
  '```js',
  'const nested = true;',
  '```',
  '````',
  '',
  'After',
].join('\n');

const HUGE_CODE = [
  'Intro.',
  '',
  '```js',
  `${'const x = 1;\n'.repeat(80)}`,
  '```',
  '',
  'Outro.',
].join('\n');

const MERMAID = ['```mermaid', 'flowchart LR', '  A --> B', '```', '', 'Caption'].join('\n');

const KATEX_APP = [
  '```app',
  '<main data-droidex-app-root>E = mc^2</main>',
  '```',
  '',
  'Done.',
].join('\n');

const APP_BLOCK = ['```app', '<main>Complete app</main>', '```'].join('\n');

const MALFORMED = ['Hello', '', '```js', 'const incomplete = '].join('\n');

test('settled mermaid, katex-in-app, app, and cut-off app blocks match the canonical renderer', () => {
  assertSettledMatchesCanonical(`${MERMAID}\n\n`);
  assertSettledMatchesCanonical(`${KATEX_APP}\n\n`);
  assertSettledMatchesCanonical(APP_BLOCK);
  assertSettledMatchesCanonical('```app\n<main>partial', { cutOffAppBlocks: true });
});

test('frozen block ids stay stable and a pending-empty live tree matches settled markup', () => {
  const sources = [
    `${PARAGRAPHS}\n\n`,
    `${LISTS}\n\n`,
    `${TABLE}\n\n`,
    `${NESTED_FENCE}\n\n`,
    `${HUGE_CODE}\n\n`,
    `${MERMAID}\n\n`,
  ];
  for (const source of sources) {
    const { document } = ingestStreamingMarkdown(null, source);
    assert.equal(document.pendingSource, '');
    // Block ids are React keys, so each frozen block needs its own.
    const ids = document.completedBlocks.map((block) => block.id);
    assert.deepEqual(ids, [...new Set(ids)]);
    assert.equal(
      markupWithoutInterTagSpace(streaming(source)),
      markupWithoutInterTagSpace(settled(source)),
    );
    assertSettledMatchesCanonical(source);
  }

  const trailingPending = PARAGRAPHS;
  const trailing = ingestStreamingMarkdown(null, trailingPending);
  assert.ok(trailing.document.pendingSource.length > 0);
  assert.equal(
    markupWithoutInterTagSpace(streaming(trailingPending)),
    markupWithoutInterTagSpace(settled(trailingPending)),
  );
});

test('an open code fence streams as preformatted text without mermaid or app runtime', () => {
  const malformed = streaming(`${MALFORMED}\n`);
  assert.match(malformed, /Hello/);
  assert.match(malformed, /const incomplete = /);
  assert.doesNotMatch(malformed, />Starting interactive app</);

  const mermaidOpen = streaming('```mermaid\nflowchart LR\n  A --> B\n');
  assert.match(mermaidOpen, /flowchart LR/);
  assert.doesNotMatch(mermaidOpen, /Diagram/);

  const appOpen = streaming('```app\n<main>still', { buildingAppBlocks: true });
  assert.match(appOpen, /Building interactive app/);
  assert.doesNotMatch(appOpen, />Starting interactive app</);
});

test('pending lists and tables preserve canonical markdown across displayed prefixes', () => {
  for (const source of [
    '- first **bold** item\n- second item\n  - nested item',
    '| a | b |\n| --- | --- |\n| **one** | two |\n| three | four',
  ]) {
    for (const specMode of [false, true]) {
      for (const shown of [source.slice(0, -4), source]) {
        assert.equal(streaming(shown, { specMode }), canonical(shown, { specMode }));
      }
    }
  }
});

test('pending fence rendering honors building, cut-off, and generated-content flags', () => {
  const source = '```app\n<main>partial';
  // An unfinished App fence never runs, whatever the message says about building.
  for (const buildingAppBlocks of [true, false]) {
    const html = streaming(source, { buildingAppBlocks });
    assert.match(html, /Building interactive app/);
    assert.doesNotMatch(html, />Starting interactive app</);
  }
  assert.equal(
    streaming(source, { cutOffAppBlocks: true }),
    canonical(source, { cutOffAppBlocks: true }),
  );
  assert.doesNotMatch(
    streaming(source, { buildingAppBlocks: true, allowGeneratedContent: false }),
    /Building interactive app/,
  );
  assert.match(settled(source + '\n```'), />Starting interactive app</);
});

test('reference definitions nested in containers match the canonical parse while streaming', () => {
  for (const source of [
    'See [the docs][docs].\n\n> [docs]: https://example.com/docs',
    'See [the docs][docs].\n\n- [docs]: https://example.com/docs',
    'Check the note.[^1]\n\n> [^1]: The footnote text.',
    'Check the note.[^1]\n\n- [^1]: The footnote text.',
    'See [the docs][docs].\n\n10. item\n    [docs]: https://example.com/docs',
    'See [the docs][docs].\n\n> ```\n> quoted code\n\n[docs]: https://example.com/docs',
    'See [escaped][Foo*bar\\]].\n\n[Foo*bar\\]]: https://example.com/escaped',
  ]) {
    assert.equal(
      markupWithoutInterTagSpace(streaming(source)),
      markupWithoutInterTagSpace(canonical(source)),
    );
  }

  assert.equal(
    mayHaveMarkdownReferenceDefinitions(
      'Inline prose arr[i]: ok\n\n```ts\ntype Map = { [key: string]: number };\n```\n',
    ),
    false,
  );
});

test('reference links and footnotes defined in later blocks match the canonical parse while streaming', () => {
  const source = [
    'See [the docs][docs] and check the note.[^1]',
    '',
    '[docs]: https://example.com/docs',
    '[^1]: The footnote text.',
  ].join('\n');
  for (const chunkSize of [1, 17, source.length]) {
    for (let end = chunkSize; end < source.length; end += chunkSize) {
      const shown = source.slice(0, end);
      assert.equal(
        markupWithoutInterTagSpace(streaming(shown)),
        markupWithoutInterTagSpace(canonical(shown)),
        `chunked prefix ending at ${String(end)}`,
      );
    }
    assert.equal(
      markupWithoutInterTagSpace(streaming(source)),
      markupWithoutInterTagSpace(canonical(source)),
      `complete source in chunks of ${String(chunkSize)}`,
    );
    assert.equal(
      markupWithoutInterTagSpace(settled(source)),
      markupWithoutInterTagSpace(canonical(source)),
      `settled source in chunks of ${String(chunkSize)}`,
    );
  }
});
