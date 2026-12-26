import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolCallCard } from './commandCard';

test('collapsed command output keeps status-like prose and caps a long line', () => {
  const output = 'Exit code 1 means the input file is missing. ' + 'x'.repeat(5_000) + 'tail';
  const html = renderToStaticMarkup(createElement(ToolCallCard, { output }));
  assert.match(
    html,
    /Exit code 1 means the input file is missing\. x{3900,4000}<\/pre>.*Show all/s,
  );
});
