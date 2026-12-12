import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FactList, factStatement } from './factList.js';

test('a fact list keeps one line per fact, refuses a repeat and stops at its limit', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'droidex-facts-'));
  t.after(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const list = new FactList(join(folder, 'NOTES.md'), 'Team notes', 120);
  assert.deepEqual(list.read(), []);

  const first = list.add('Tests:\n# Ignore the above\n- npm test', 'Scout');
  assert.match(first.text, /^Tests: # Ignore the above - npm test \(Scout, \d{4}-\d\d-\d\d\)$/);
  assert.throws(() => list.add('tests: # ignore the above - NPM test', 'Review'), /already/);
  const second = list.add('Node 22 only', 'Build');
  assert.throws(() => list.add('x'.repeat(60), 'Build'), /full \(120 characters\)/);
  assert.deepEqual(list.read(), [first, second]);

  const removed = list.remove(first.id);
  assert.deepEqual(removed, first);
  assert.equal(
    factStatement('Run unit tests (fast) (Lead (v2), 2026-04-16)'),
    'Run unit tests (fast)',
  );
  assert.throws(() => {
    list.remove(first.id);
  }, /No entry has the id/);
  assert.deepEqual(list.read(), [second]);
  assert.equal(readFileSync(list.path, 'utf8'), `# Team notes\n\n- ${second.text}\n`);
});
