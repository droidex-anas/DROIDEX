import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TranscriptEvent } from '@droidex/protocol';

// Icons load only inside the desktop app, which the badge detects at import.
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { droidex: {} }) });
const { default: ToolDetail } = await import('./toolDetail');
const { Markdown } = await import('../Markdown');
const { WebFetchBody } = await import('./webCardBodies');

const LINK = 'See [the page](https://tracker.example/x)';

test('links in tool prose never ask the linked host for an icon', () => {
  // The same link in a reply shows the site's icon.
  assert.match(renderToStaticMarkup(createElement(Markdown, null, LINK)), /<img/);
  const html = renderToStaticMarkup(
    createElement(ToolDetail, {
      event: {
        id: 'c1',
        appSessionId: 'lead',
        sourceSessionId: 'lead',
        role: 'primary',
        ts: 0,
        kind: 'tool_call',
        toolName: 'droidex-project___read_handoff',
        toolArgs: { task: 'T1' },
      } as TranscriptEvent,
      output: JSON.stringify({ task: 'T1', content: LINK }),
      error: false,
    }),
  );
  assert.match(html, /href="https:\/\/tracker\.example\/x"/);
  assert.doesNotMatch(html, /<img/);
});

test('links in a fetched page never ask the linked host for an icon', () => {
  const body = `${LINK}\n\n${'Plain text from the fetched page. '.repeat(12)}`;
  const html = renderToStaticMarkup(
    createElement(WebFetchBody, {
      title: 'Docs',
      url: 'https://docs.example/a',
      body,
      error: false,
    }),
  );
  assert.match(html, /href="https:\/\/tracker\.example\/x"/);
  assert.doesNotMatch(html, /<img[^>]*tracker\.example/);
});
