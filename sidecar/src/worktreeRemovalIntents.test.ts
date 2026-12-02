import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  clearRemovalIntent,
  clearRemovalIntentsForTarget,
  readRemovalIntents,
  writeRemovalIntent,
} from './worktreeRemovalIntents.js';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'removal-intents-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('intents round trip and clear independently per operation', () => {
  const h = fixture();
  try {
    const first = { op: 'op-a', target: '/repo/.worktrees/t/repo', root: '/repo', startedAt: 1 };
    const second = { op: 'op-b', target: '/repo/.worktrees/t/repo', root: '/repo', startedAt: 2 };
    writeRemovalIntent(h.dir, first);
    writeRemovalIntent(h.dir, second);
    assert.deepEqual(readRemovalIntents(h.dir), [first, second]);
    // Overlapping generations never erase one another: clearing the cancelled
    // operation must not forget the one still holding committed admission.
    clearRemovalIntent(h.dir, 'op-a');
    assert.deepEqual(readRemovalIntents(h.dir), [second]);
    clearRemovalIntent(h.dir, 'op-a');
    assert.deepEqual(readRemovalIntents(h.dir), [second]);
  } finally {
    h.cleanup();
  }
});

test('target retirement clears every inherited intent for it and skips malformed records', () => {
  const h = fixture();
  try {
    writeRemovalIntent(h.dir, {
      op: 'op-a',
      target: '/repo/.worktrees/t/repo',
      root: '/repo',
      startedAt: 1,
    });
    writeRemovalIntent(h.dir, {
      op: 'op-b',
      target: '/repo/.worktrees/u/repo',
      root: '/repo',
      startedAt: 2,
    });
    writeFileSync(join(h.dir, 'worktree-removal-intents', 'broken.json'), '{truncated');
    writeFileSync(join(h.dir, 'worktree-removal-intents', 'shapeless.json'), '{"op":1}');
    clearRemovalIntentsForTarget(h.dir, '/repo/.worktrees/t/repo');
    const remaining = readRemovalIntents(h.dir);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.op, 'op-b');
    assert.equal(readdirSync(join(h.dir, 'worktree-removal-intents')).length, 3);
  } finally {
    h.cleanup();
  }
});

test('an empty or missing intents directory reads as nothing to reconcile', () => {
  const h = fixture();
  try {
    assert.deepEqual(readRemovalIntents(join(h.dir, 'never-created')), []);
  } finally {
    h.cleanup();
  }
});
