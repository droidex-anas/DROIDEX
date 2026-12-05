const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SENTINEL } = require('./mainBootEval.cjs');
const { SENTINEL: IPC_SENTINEL } = require('./mainIpcEval.cjs');

function runEval(script, args = [], env = process.env) {
  return spawnSync(process.execPath, [path.join(__dirname, script), ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    env,
  });
}

function withRejectionDeadline(promise, timeoutMs, message) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

test('main.cjs evaluates under a stubbed electron without throwing', () => {
  const result = runEval('mainBootEval.cjs', [], {
    ...process.env,
    SENTRY_DSN: '',
    ELECTRON_START_URL: '',
    SIDECAR_ENTRY: '',
  });

  assert.equal(
    result.status,
    0,
    `main.cjs failed during module evaluation\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  assert.match(result.stdout, new RegExp(`^${SENTINEL}$`, 'm'));
  assert.doesNotMatch(result.stderr, /ReferenceError|before initialization/);
});

test('main validates a profile override before app.setPath and explains a failure', () => {
  for (const profile of ['blank', 'fresh', 'padded']) {
    const result = runEval('mainBootEval.cjs', [profile]);
    assert.equal(result.status, 0, `${profile}: ${result.stderr}`);
    assert.match(result.stdout, new RegExp(`^${SENTINEL}$`, 'm'));
  }

  const relative = runEval('mainBootEval.cjs', ['relative']);
  assert.equal(relative.status, 1);
  assert.match(relative.stderr, /DROIDEX_USER_DATA_DIR must be an absolute path/);

  const uncreatable = runEval('mainBootEval.cjs', ['file']);
  assert.equal(uncreatable.status, 1);
  assert.match(uncreatable.stderr, /Cannot create the DROIDEX profile directory/);
  assert.match(uncreatable.stderr, /DROIDEX_USER_DATA_DIR to a writable absolute directory/);
});

test("privileged IPC handlers reject every sender but the main window's top frame", () => {
  const result = runEval('mainIpcEval.cjs');
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, new RegExp(`^${IPC_SENTINEL}$`, 'm'));
});

test('the main window guards navigation and requests and tears down with its renderer', (t) => {
  let env = process.env;
  if (process.platform !== 'win32') {
    const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-fake-git-'));
    t.after(() => fs.rmSync(fakeRoot, { recursive: true, force: true }));
    fs.writeFileSync(
      path.join(fakeRoot, 'git'),
      `#!/bin/sh
if [ "$3" = "rev-parse" ]; then
  case "\${2##*/}" in
    droidex-ipc-eval-*)
      if [ "$LC_ALL" = "C" ]; then
        echo "fatal: not a git repository (or any of the parent directories): .git" >&2
      else
        echo "fatal: pas un dépôt git" >&2
      fi
      exit 128
      ;;
  esac
fi
real_git=$(PATH="$PR_TEST_REAL_PATH" command -v git) || exit 127
exec "$real_git" "$@"
`,
      { mode: 0o755 },
    );
    env = {
      ...process.env,
      PATH: `${fakeRoot}${path.delimiter}${process.env.PATH}`,
      PR_TEST_REAL_PATH: process.env.PATH,
      LC_ALL: 'fr_FR.UTF-8',
    };
  }
  const result = runEval('mainIpcEval.cjs', ['window'], env);
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, new RegExp(`^${IPC_SENTINEL}$`, 'm'));
});

test('no window exists before the Canvas preview session is configured', () => {
  // A guest can only attach to a window, and before that session is configured it
  // routes DIRECT. `activate` arriving during startup must wait for the same
  // setup rather than race it into a second window.
  const result = runEval('mainIpcEval.cjs', ['startup']);
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, new RegExp(`^${IPC_SENTINEL}$`, 'm'));
});

test('remote pairing during activation waits for the Canvas preview session', () => {
  const result = runEval('mainIpcEval.cjs', ['remote-pairing-startup']);
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, new RegExp(`^${IPC_SENTINEL}$`, 'm'));
});

test('main tolerates closed stdout and stderr pipes while logging', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-main-stdio-epipe-'));
  let child = null;
  t.after(() => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  });
  child = spawn(
    process.execPath,
    [require.resolve('./mainStdioEval.cjs'), path.join(root, 'userdata')],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  const closing = Promise.all([once(child.stdout, 'close'), once(child.stderr, 'close')]);
  child.stdout.destroy();
  child.stderr.destroy();
  await withRejectionDeadline(closing, 5_000, 'Timed out closing the stdio pipes.');
  child.stdin.end('write\n');

  const [code, signal] = await withRejectionDeadline(
    once(child, 'exit'),
    5_000,
    'Timed out waiting for the stdio probe to exit.',
  );
  assert.equal(code, 0);
  assert.equal(signal, null);
});
