// Finds the test files a change can affect by walking import paths backwards
// from the changed files. Any quoted path to a file of the repository counts as an
// import, so a worker URL, a spawned script or a file read from disk is followed too.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path/posix';

const TEST_FILE = /\.test\.(ts|cjs)$/;
const SOURCE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;
// Erased before the code runs, so a type change cannot fail a test at runtime.
const TYPE_IMPORT = /\b(?:import|export)\s+type\s[^'";]*?from\s*['"][^'"]+['"]/g;
const QUOTED = /(['"`])([^'"`\s]+)\1/g;
const ALIASES = {
  '@droidex/protocol': 'packages/protocol/src/index.ts',
  '@droidex/protocol/wire': 'packages/protocol/src/wire.ts',
  '@droidex/icons': 'packages/icons/src/index.ts',
  // ESLint finds its configuration by itself.
  eslint: 'eslint.config.js',
};

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

/** Committed, staged, unstaged and untracked changes since the branch left `base`. */
export function changedFiles(root, base) {
  const mergeBase = git(root, 'merge-base', base, 'HEAD')[0].trim();
  return [
    ...git(root, 'diff', '--name-only', '--no-renames', '-z', mergeBase),
    ...git(root, 'ls-files', '--others', '--exclude-standard', '-z'),
  ];
}

function importedFile(files, from, path) {
  if (ALIASES[path]) return ALIASES[path];
  const target = join(dirname(from), path);
  const stem = target.replace(/\.js$/, '');
  const endings = ['.ts', '.tsx', '.js', '.cjs', '/index.ts', '/index.js'];
  return [target, ...endings.map((ending) => stem + ending), path].find((file) => files.has(file));
}

/** Related test files, the most directly affected first. */
export function relatedTests(root, changed) {
  // A deleted file has no code of its own, but whatever still imports it counts.
  const known = [
    ...git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'),
    ...changed,
  ];
  // The held-out suite runs in CI only and is never read here.
  const files = new Set(known.filter((file) => !file.startsWith('sidecar/regression/')));

  const importers = new Map();
  for (const file of files) {
    if (!SOURCE_FILE.test(file) || !existsSync(join(root, file))) continue;
    const code = readFileSync(join(root, file), 'utf8').replace(TYPE_IMPORT, '');
    for (const [, , path] of code.matchAll(QUOTED)) {
      const target = importedFile(files, file, path);
      if (!target || target === file) continue;
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target).add(file);
    }
  }

  const reached = new Set(changed.filter((file) => files.has(file)));
  for (const file of reached)
    for (const importer of importers.get(file) ?? []) reached.add(importer);
  return [...reached].filter((file) => TEST_FILE.test(file) && existsSync(join(root, file)));
}
