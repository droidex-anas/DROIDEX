import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('./check-ui-sizes.mjs', import.meta.url));

/** A repository whose first commit holds one screen with an old size. */
function repository(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'droidex-ui-sizes-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: root,
    });
  const check = () => spawnSync(process.execPath, [checker], { cwd: root, encoding: 'utf8' });
  const screen = (name: string, body: string) => {
    writeFileSync(join(root, 'src', name), `export const View = () => ${body};\n`);
  };

  mkdirSync(join(root, 'src'));
  screen('Old.tsx', '<div className="h-9 rounded-md text-body" />');
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'base');
  return { root, git, check, screen };
}

test('a change may keep or move an old size but not add one', (t) => {
  const { root, git, check, screen } = repository(t);
  renameSync(join(root, 'src/Old.tsx'), join(root, 'src/Moved.tsx'));
  git('add', '.');
  screen('Moved.tsx', '<Part />');
  screen('Part.tsx', '<div className="h-9 rounded-md text-body" aria-label="Make it rounded" />');
  const moved = check();
  assert.equal(moved.status, 0, moved.stderr);

  screen('New.tsx', '<div className="hover:h-9 h-control-md gap-2" style={{ fontSize: 11 }} />');
  const added = check();
  assert.equal(added.status, 1);
  assert.match(added.stderr, /New\.tsx:1 {2}h-9:/);
  assert.match(added.stderr, /New\.tsx:1 {2}fontSize: 11:/);
  assert.doesNotMatch(added.stderr, /gap-2:|control-md:/);
});

test('a merge being committed answers for its own sizes, not for those it brings in', (t) => {
  const { git, check, screen } = repository(t);
  git('checkout', '-qb', 'work');
  git('commit', '-qm', 'work', '--allow-empty');
  git('checkout', '-qb', 'theirs', 'HEAD~1');
  screen('Theirs.tsx', '<div className="h-9" />');
  git('add', '.');
  git('commit', '-qm', 'theirs');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', 'work');
  git('merge', '-q', '--no-commit', '--no-ff', 'origin/main');
  const merging = check();
  assert.equal(merging.status, 0, merging.stderr);

  screen('Mine.tsx', '<div className="h-9" />');
  assert.match(check().stderr, /Mine\.tsx:1 {2}h-9:/);
});
