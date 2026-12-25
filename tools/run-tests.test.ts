import assert from 'node:assert/strict';
import test from 'node:test';
import { selectChangedTests, SLOW_CANVAS_TESTS } from './run-tests.mjs';

const [slowA, slowB] = [...SLOW_CANVAS_TESTS];

test('selectChangedTests skips slow Canvas design tests for non-Canvas edits', () => {
  const fast = 'src/components/example-fast.test.ts';
  assert.ok(slowA && slowB);

  const result = selectChangedTests(['src/components/ExampleView.tsx'], [fast, slowA, slowB]);
  assert.deepEqual(result.nearest, [fast]);
  assert.equal(result.skippedSlow, 2);
  assert.equal(result.rest, 0);
});

test('selectChangedTests keeps slow Canvas design tests when Canvas, kits, fixtures, or compiler change', () => {
  const triggers = [
    'sidecar/src/canvas/example.ts',
    'sidecar/src/testing/canvasBridgeSupport.example.ts',
    'sidecar/src/testing/sampleKit.example.ts',
    'sidecar/src/testing/shadcnLibraryFixture.example.ts',
    'src/features/canvas/ExampleBoard.tsx',
    'electron/canvasExample.cjs',
    'tools/export-kit-example.mjs',
    'packages/protocol/src/canvas-example.ts',
    'packages/protocol/src/design-system-example.ts',
    'packages/protocol/src/wire/canvas-example.ts',
  ];
  for (const file of triggers) {
    const result = selectChangedTests([file], [slowA]);
    assert.deepEqual(result.nearest, [slowA], `expected ${file} to keep slow Canvas tests`);
    assert.equal(result.skippedSlow, 0, `expected ${file} not to skip slow Canvas tests`);
  }
});
