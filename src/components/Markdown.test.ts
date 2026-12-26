import assert from 'node:assert/strict';
import { text } from 'node:stream/consumers';
import test from 'node:test';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerenderToNodeStream } from 'react-dom/static';
import { Markdown, MarkdownTree, markdownFenceOptions } from './Markdown';
import { SpecRenderer } from './SpecRenderer';
import { resetMarkdownOutputCacheForTest } from '../lib/markdownOutputCache';

test('disabled generated content renders svg and app fences as escaped code', () => {
  const disabled = (source: string) =>
    renderToStaticMarkup(createElement(Markdown, { allowGeneratedContent: false }, source));

  const svg = disabled('```svg\n<svg onload="globalThis.pwned=true"></svg>\n```');
  assert.doesNotMatch(svg, /<svg[^>]*\sonload=/i);
  assert.match(svg, /&lt;svg onload=/);

  const app = disabled('```app\n<p>Untrusted preview content</p>\n```');
  assert.match(app, /&lt;p&gt;Untrusted preview content&lt;\/p&gt;/);
  assert.doesNotMatch(app, /aria-label="Play app"/);
});

test('generated SVG stays in image context in chat and spec previews', () => {
  const payload =
    '<svg xmlns="http://www.w3.org/2000/svg" onload="globalThis.pwned=true" viewBox="0 0 4 2"><title> Authored "<tspan>flow</tspan>" </title><desc>Input   to output</desc><rect width="4" height="2"/></svg>';
  const source = `\`\`\`svg\n${payload}\n\`\`\``;
  const previews = [
    createElement(Markdown, null, source),
    createElement(SpecRenderer, { content: source }),
  ];
  for (const preview of previews) {
    const html = renderToStaticMarkup(preview);
    assert.match(html, /<img[^>]*src="data:image\/svg\+xml;charset=utf-8,/);
    assert.match(html, /alt="Authored &quot;flow&quot;\. Input to output"/);
    assert.doesNotMatch(html, /\sonload=/);
  }
  assert.match(
    renderToStaticMarkup(createElement(SpecRenderer, { content: '```svg\n<svg/>\n```' })),
    /alt="SVG diagram"/,
  );
});

test('a picture on disk loads from a path with spaces, as the Library keeps its files', () => {
  const picture = (name: string) =>
    renderToStaticMarkup(
      createElement(Markdown, null, `![Shot](</Users/me/Application Support/${name}>)`),
    );
  const folder = 'droidex-img://local/\\?p=%2FUsers%2Fme%2FApplication%20Support%2F';
  assert.match(picture('a b.png'), new RegExp(`src="${folder}a%20b\\.png`));
  assert.match(picture('100%.png'), new RegExp(`src="${folder}100%25\\.png`));
  // What follows a ? only busts a cache.
  assert.match(picture('a.png?v=2'), new RegExp(`src="${folder}a\\.png&amp;w=512"`));
});

test('a linked image renders one image control without a wrapping anchor', () => {
  const imageOnly = '[![Preview](https://x.test/a.png)](https://x.test/full)';
  const imageAndText = '[![Preview](https://x.test/a.png) full size](https://x.test/full)';
  for (const source of [imageOnly, imageAndText]) {
    const html = renderToStaticMarkup(createElement(Markdown, null, source));
    assert.match(html, /<button[^>]*title="View Preview"/, source);
    assert.doesNotMatch(html, /<a[^>]*href="https:\/\/x\.test\/full"/, source);
    // Link text beside the image still renders.
    if (source === imageAndText) assert.match(html, /full size/);
  }
});

test('a streaming response keeps the same element types across renders', () => {
  // react-markdown uses each `components` entry as the JSX element type, so a
  // map rebuilt per render makes React remount the whole response on every
  // streamed token: App iframes reload, Mermaid diagrams restart, and anything
  // the reader is interacting with is thrown away. The output tree carries
  // those types, so type identity across two renders is the invariant.
  const typesIn = (node: ReactNode, types: unknown[] = []): unknown[] => {
    if (Array.isArray(node)) {
      for (const child of node) typesIn(child, types);
      return types;
    }
    if (!isValidElement(node)) return types;
    types.push(node.type);
    return typesIn((node.props as { children?: ReactNode }).children, types);
  };
  const renderTree = (source: string, specMode = false) =>
    MarkdownTree({
      children: source,
      specMode,
      fenceOptions: markdownFenceOptions(source, {
        allowGeneratedContent: true,
        buildingAppBlocks: true,
        cutOffAppBlocks: false,
      }),
    });

  const source = '```app\n<main>Live app</main>\n```\n\nA paragraph with `inline code`.';
  const first = typesIn(renderTree(source)).filter((type) => typeof type === 'function');
  const second = typesIn(
    renderTree(`${source}\n\nTrailing prose while the answer streams.`),
  ).filter((type) => typeof type === 'function');

  assert.ok(first.length > 0);
  // Depth-first order is document order, so the prefix covers the shared head:
  // the same fence, paragraph and inline code types serve both renders.
  assert.deepEqual(second.slice(0, first.length), first);
  // Spec mode is a different presentation, and so a different stable map.
  const spec = typesIn(renderTree(source, true)).filter((type) => typeof type === 'function');
  assert.notEqual(spec[0], first[0]);
});

test('settled rows share one output tree without baking in per-row fence state', () => {
  // The cache stores the parsed tree, but building/cut-off/generated-content
  // state is per-row context read at render time: whichever row populates the
  // entry must never decide how another row with the same source renders.
  const source = '```app\n<main>partial';
  resetMarkdownOutputCacheForTest();
  const building = renderToStaticMarkup(
    createElement(Markdown, { buildingAppBlocks: true }, source),
  );
  const settled = renderToStaticMarkup(createElement(Markdown, null, source));

  assert.match(building, /Building interactive app/);
  assert.doesNotMatch(settled, /Building interactive app/);
  assert.match(settled, /role="alert"/);

  // Opposite order over a cold cache: whichever row populates the entry first
  // must never decide how the other renders.
  resetMarkdownOutputCacheForTest();
  assert.equal(renderToStaticMarkup(createElement(Markdown, null, source)), settled);
  assert.match(
    renderToStaticMarkup(createElement(Markdown, { buildingAppBlocks: true }, source)),
    /Building interactive app/,
  );

  const generatedOff = renderToStaticMarkup(
    createElement(Markdown, { allowGeneratedContent: false }, '```app\n<p>x</p>\n```'),
  );
  assert.match(generatedOff, /&lt;p&gt;x/);
  assert.match(
    renderToStaticMarkup(createElement(Markdown, null, '```app\n<p>x</p>\n```')),
    />Starting interactive app</,
  );
});

test('fences in a language the highlighter knows render as tokens', async () => {
  const { prelude } = await prerenderToNodeStream(
    createElement(Markdown, null, '```ts\nconst answer = "droid";\n\nexport { answer };\n```'),
  );
  const html = await text(prelude);

  assert.match(html, /--code-keyword\)">const</);
  assert.match(html, /--code-string\)">&quot;droid&quot;/);
  // Selecting the card copies its text: blank lines must not double.
  const codeText = /<code[^>]*>([\s\S]*?)<\/code>/.exec(html)?.[1].replace(/<[^>]+>/g, '');
  assert.equal(codeText, 'const answer = &quot;droid&quot;;\n\nexport { answer };');
});
