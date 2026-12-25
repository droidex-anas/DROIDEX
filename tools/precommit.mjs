// The pre-commit hook. CI runs all of these checks on every pull request, so a
// check is left out here only when no staged file can change its result.
import { execFileSync, spawn, spawnSync } from 'node:child_process';

const staged = execFileSync('git', ['diff', '--cached', '--name-only', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);
// Started by hand with nothing staged, it runs everything.
const stages = (pattern) => staged.length === 0 || staged.some((file) => pattern.test(file));

// First and alone: it rewrites staged files and hides unstaged changes meanwhile.
const lint = spawnSync('npx', ['lint-staged'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (lint.status !== 0) process.exit(1);

const checks = ['quality:file-size', 'quality:tech-debt'];
if (stages(/\.(?:[cm]?[jt]sx?|json)$/))
  checks.push('typecheck:incremental', 'sidecar:typecheck:incremental');
if (stages(/^(?:electron\/.*\.cjs|tools\/check-electron-syntax\.mjs)$/))
  checks.push('electron:check');
if (
  stages(
    /^(?:src\/.*\.tsx|tools\/(?:check-design-tokens\.mjs|design-token-baseline\.json|eslint\/design-tokens\.mjs))$/,
  )
)
  checks.push('quality:design-tokens');
if (stages(/^(?:src\/.*\.tsx|tools\/(?:check-ui-sizes\.mjs|eslint\/design-tokens\.mjs))$/))
  checks.push('quality:ui-sizes');

function run(script) {
  const child = spawn(process.execPath, ['--run', script]);
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  return new Promise((done) => {
    child.on('close', (code) => {
      if (code !== 0) process.exitCode = 1;
      console.log(code === 0 ? `✔ ${script}` : `✖ ${script}\n${output}`);
      done();
    });
  });
}

await Promise.all(checks.map(run));
