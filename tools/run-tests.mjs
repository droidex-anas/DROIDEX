// Runs the Node test suites:
//
//   node tools/run-tests.mjs frontend electron    whole suites
//   node tools/run-tests.mjs src/lib/x.test.ts    single files
//   node tools/run-tests.mjs --changed            tests related to your changes
//
// Any --test-* flag is handed to Node, for example --test-name-pattern=resume.
//
// Each test file runs in its own process. Loading TypeScript through tsx there
// recompiled the same modules hundreds of times and took most of the run, so
// the files are bundled once, with shared chunks, and Node runs the result.
import { spawn } from 'node:child_process';
import { globSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { constants, getPriority, setPriority } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { changedFiles, relatedTests } from './related-tests.mjs';
import takeTestLock from './test-lock.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const SUITES = {
  frontend: {
    cwd: root,
    globs: [
      'src/**/*.test.ts',
      'tools/**/*.test.ts',
      'packages/protocol/src/**/*.test.ts',
      'relay/src/**/*.test.ts',
      'remote-web/src/**/*.test.ts',
    ],
  },
  sidecar: {
    cwd: join(root, 'sidecar'),
    globs: ['src/**/*.test.ts'],
    preload: 'src/testing/isolatedTestEnv.ts',
  },
  // CommonJS that Node runs as it is.
  electron: { cwd: root, globs: ['electron/*.test.cjs'], bundle: false },
};

// A change to a shared type or primitive reaches most of a suite. Past this
// many files the nearest tests run here and CI runs the rest.
const MAX_RELATED = 40;

// Ends a file that hangs, which would otherwise hold the machine's test lock.
const FILE_TIMEOUT_MS = 180_000;

function suiteFiles(suite) {
  return globSync(suite.globs, { cwd: suite.cwd }).sort();
}

/** Groups repository-relative test files by the suite that owns them. */
function groupBySuite(tests) {
  return Object.values(SUITES)
    .map((suite) => {
      const owned = new Set(suiteFiles(suite).map((file) => resolve(suite.cwd, file)));
      const files = tests
        .map((test) => resolve(root, test))
        .filter((test) => owned.has(test))
        .map((test) => relative(suite.cwd, test));
      return { suite, files };
    })
    .filter(({ files }) => files.length > 0);
}

// Tests and the code they import find files next to their own source, so each
// bundled module keeps the location of the file it came from.
const sourceLocations = {
  name: 'source-locations',
  setup(build) {
    // Tailwind has no export map, so Node needs the extension esbuild fills in.
    build.onResolve({ filter: /^tailwindcss\/[^.]+$/ }, ({ path }) => ({
      path: `${path}.js`,
      external: true,
    }));
    build.onLoad({ filter: /\.(ts|tsx|js|mjs|cjs)$/ }, async ({ path }) => {
      const code = await readFile(path, 'utf8');
      const locations = {
        ...(code.includes('import.meta.url') && { __sourceUrl: pathToFileURL(path).href }),
        ...(code.includes('import.meta.dirname') && { __sourceDir: dirname(path) }),
        // Only CommonJS reads these two; an ES module may declare its own.
        ...(!/^\s*(import|export)\b/m.test(code) && {
          ...(code.includes('__dirname') && { __dirname: dirname(path) }),
          ...(code.includes('__filename') && { __filename: path }),
        }),
      };
      const names = Object.entries(locations);
      if (names.length === 0) return undefined;
      const declared = names.map(([name, value]) => `${name}=${JSON.stringify(value)}`).join();
      // On the first line, to keep line numbers, after a hashbang or directive.
      const [head] = /^(#!.*\n)?(\s*(['"])use strict\3;?)?/.exec(code);
      return {
        contents: `${head}var ${declared};${code.slice(head.length)}`,
        loader: path.endsWith('.tsx') ? 'tsx' : path.endsWith('.ts') ? 'ts' : 'js',
      };
    });
  },
};

/** Compiles the files into the suite's .test-build directory and returns their new paths. */
async function bundle(cwd, files) {
  const esbuild = createRequire(join(cwd, 'package.json'))('esbuild');
  const outdir = '.test-build';
  rmSync(join(cwd, outdir), { recursive: true, force: true });
  await esbuild.build({
    absWorkingDir: cwd,
    entryPoints: files,
    tsconfig: 'tsconfig.json',
    outdir,
    outbase: '.',
    outExtension: { '.js': '.mjs' },
    chunkNames: 'chunks/[name]-[hash]',
    bundle: true,
    splitting: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    jsx: 'automatic',
    sourcemap: 'linked',
    sourcesContent: false,
    logLevel: 'error',
    packages: 'external',
    // tsconfig.json maps this one to a file, which would be bundled as a second copy.
    external: ['zod/v3'],
    loader: { '.css': 'empty', '.woff2': 'empty', '.svg': 'empty' },
    define: { 'import.meta.url': '__sourceUrl', 'import.meta.dirname': '__sourceDir' },
    banner: {
      js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);",
    },
    plugins: [sourceLocations],
  });
  return files.map((file) => join(outdir, file.replace(/\.ts$/, '.mjs')));
}

let child;
let stopped = false;

async function run({ suite, files }, nodeFlags) {
  let tests = files;
  const flags = ['--test', '--enable-source-maps', `--test-timeout=${FILE_TIMEOUT_MS}`];
  // Node prints TAP instead when the output is not a terminal, as in CI.
  if (!nodeFlags.some((flag) => flag.startsWith('--test-reporter=')))
    flags.push('--test-reporter=spec');
  flags.push(...nodeFlags);
  if (suite.bundle !== false) {
    const entries = suite.preload ? [suite.preload, ...files] : files;
    const compiled = await bundle(suite.cwd, entries);
    if (suite.preload) flags.push('--import', `./${compiled.shift()}`);
    tests = compiled;
  }
  if (stopped) return false;
  child = spawn(process.execPath, [...flags, ...tests], { cwd: suite.cwd, stdio: 'inherit' });
  return new Promise((done, fail) => {
    child.on('error', fail);
    child.on('exit', (code) => done(code === 0));
  });
}

const args = process.argv.slice(2);
const nodeFlags = args.filter((arg) => arg.startsWith('--test-'));
const changed = args.findLast((arg) => arg === '--changed' || arg.startsWith('--changed='));
const names = args.filter((arg) => !arg.startsWith('--'));

const groups = names
  .filter((name) => SUITES[name])
  .map((name) => ({ suite: SUITES[name], files: suiteFiles(SUITES[name]) }));
groups.push(...groupBySuite(names.filter((name) => !SUITES[name])));

if (changed) {
  const base = changed.split('=')[1] ?? 'origin/main';
  const related = relatedTests(root, changedFiles(root, base));
  const nearest = related.slice(0, MAX_RELATED);
  const rest = related.length - nearest.length;
  console.log(
    `${nearest.length} test files related to changes since ${base}` +
      (rest > 0 ? `, the nearest of ${related.length}. CI runs the other ${rest}.` : '.'),
  );
  groups.push(...groupBySuite(nearest));
  nodeFlags.unshift('--test-concurrency=2', '--test-reporter=dot');
}

const unknown = names.filter(
  (name) => !SUITES[name] && groupBySuite([name]).length === 0,
);
if (unknown.length > 0) {
  console.error(`Not a suite or a test file: ${unknown.join(', ')}`);
  process.exit(1);
}
if (groups.length === 0 && !changed) {
  console.error('Name a suite (frontend, sidecar, electron), test files, or --changed.');
  process.exit(1);
}

if (groups.length > 0) {
  await takeTestLock();
  // Stay out of the way of the editor, the app and other agents.
  const { PRIORITY_BELOW_NORMAL } = constants.priority;
  if (getPriority() < PRIORITY_BELOW_NORMAL) setPriority(PRIORITY_BELOW_NORMAL);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(signal, () => {
      stopped = true;
      process.exitCode = 1;
      // Node's test runner ends its own children on this signal, but not on SIGHUP.
      child?.kill('SIGTERM');
    });
}
for (const group of groups) {
  if (stopped) break;
  if (!(await run(group, nodeFlags))) process.exitCode = 1;
}
