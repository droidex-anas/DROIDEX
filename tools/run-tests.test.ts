import assert from 'node:assert/strict';
import test from 'node:test';
import { selectChangedTests, SLOW_CANVAS_TESTS } from './run-tests.mjs';

test('selectChangedTests skips slow Canvas design tests for non-Canvas edits locally', () => {
  const slowA = 'sidecar/src/canvas/canvasExport.test.ts';
  const slowB = 'sidecar/src/canvas/compiler.test.ts';
  const fast = 'src/components/chat.test.ts';
  assert.ok(SLOW_CANVAS_TESTS.has(slowA));
  assert.ok(SLOW_CANVAS_TESTS.has(slowB));

  const result = selectChangedTests(['src/components/ChatView.tsx'], [fast, slowA, slowB], {
    ci: false,
  });
  assert.deepEqual(result.nearest, [fast]);
  assert.equal(result.skippedSlow, 2);
  assert.equal(result.rest, 0);
});

test('selectChangedTests keeps slow Canvas design tests when Canvas, kits, or compiler change', () => {
  const slow = 'sidecar/src/canvas/compiler.test.ts';
  const triggers = [
    'sidecar/src/canvas/compiler.ts',
    'sidecar/src/canvas/presets/droidex/kit.json',
    'src/features/canvas/CanvasBoard.tsx',
    'electron/canvasPreview.cjs',
    'tools/export-kit.mjs',
    'packages/protocol/src/canvas.ts',
    'packages/protocol/src/design-systems.ts',
    'packages/protocol/src/wire/canvasCore.ts',
  ];
  for (const file of triggers) {
    const result = selectChangedTests([file], [slow], { ci: false });
    assert.deepEqual(result.nearest, [slow], `expected ${file} to keep slow Canvas tests`);
    assert.equal(result.skippedSlow, 0, `expected ${file} not to skip slow Canvas tests`);
  }
});

test('selectChangedTests keeps every test in CI regardless of changed files', () => {
  const slow = 'sidecar/src/canvas/canvasExport.test.ts';
  const result = selectChangedTests(['src/components/ChatView.tsx'], [slow], { ci: true });
  assert.deepEqual(result.nearest, [slow]);
  assert.equal(result.skippedSlow, 0);
});
