import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ingestStreamingMarkdown,
  type StreamingBlock,
  type StreamingDocument,
} from './streamingMarkdown';

function parse(source: string): StreamingDocument {
  return ingestStreamingMarkdown(null, source).document;
}

function sources(document: StreamingDocument): string[] {
  return document.completedBlocks.map((block) => block.source);
}

function kinds(document: StreamingDocument): string[] {
  return document.completedBlocks.map((block) => block.kind);
}

function assertFrozenPrefixStable(full: string): void {
  let previous: { source: string; document: StreamingDocument } | null = null;
  let frozen: StreamingBlock[] = [];
  for (let index = 1; index <= full.length; index += 1) {
    const source = full.slice(0, index);
    const { document } = ingestStreamingMarkdown(previous, source);
    for (let blockIndex = 0; blockIndex < frozen.length; blockIndex += 1) {
      const prior = frozen[blockIndex];
      const next = document.completedBlocks[blockIndex];
      assert.ok(next, `completed block ${String(blockIndex)} disappeared at ${String(index)}`);
      assert.equal(next.id, prior?.id);
      assert.equal(next.kind, prior?.kind);
      assert.ok(
        next.source.startsWith(prior?.source ?? '') &&
          /^\s*$/.test(next.source.slice(prior?.source.length ?? 0)),
        'frozen block source may only grow by trailing whitespace',
      );
    }
    frozen = [...document.completedBlocks];
    previous = { source, document };
    assert.equal(sources(document).join('') + document.pendingSource, source);
  }
}

test('append-only ingest scans only the pending suffix and matches a full parse', () => {
  const closed = 'Intro paragraph.\n\n';
  const first = ingestStreamingMarkdown(null, closed);
  const growing = `${closed}\`\`\`js\n${'const x = 1;\n'.repeat(20)}`;
  const second = ingestStreamingMarkdown({ source: closed, document: first.document }, growing);
  assert.equal(second.stats.usedIncremental, true);
  assert.equal(second.stats.scannedChars, growing.length - closed.length);
  assert.equal(second.document.pendingKind, 'fence');
  assert.equal(second.document.pendingFenceInfo, 'js');
  assert.deepEqual(kinds(second.document), ['paragraph']);
  assert.deepEqual(second.document, parse(growing));
});

test('an open fence rescans only its unfinished line and appended suffix', () => {
  const opening = '```js\n';
  const firstSource = `${opening}${'const x = 1;\n'.repeat(30)}partial`;
  const first = ingestStreamingMarkdown(null, firstSource);
  assert.equal(first.document.pendingKind, 'fence');

  const appended = 'const y = 2;\n';
  const second = ingestStreamingMarkdown(
    { source: firstSource, document: first.document },
    `${firstSource}${appended}`,
  );
  assert.equal(second.document.pendingKind, 'fence');
  assert.equal(
    second.document.pendingSource,
    `${opening}${'const x = 1;\n'.repeat(30)}partial${appended}`,
  );
  assert.equal(second.stats.scannedChars, 'partial'.length + appended.length);
  assert.equal(second.stats.usedIncremental, true);
});

test('streaming tokens never remove or rewrite frozen blocks', () => {
  const full = [
    'First paragraph.',
    '',
    '- list item',
    '- still listing',
    '',
    '# Heading',
    '',
    '```js',
    'const frozen = true;',
    '```',
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    'Tail paragraph that is still growing',
  ].join('\n');
  assertFrozenPrefixStable(`${full}\n`);
});
