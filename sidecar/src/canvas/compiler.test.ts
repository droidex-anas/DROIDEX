import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import {
  CompileCancelledError,
  CompileFailedError,
  CompilerUnavailableError,
  CompilerWorker,
  RUNTIME_UNAVAILABLE,
  type CompiledDesign,
} from './compiler.js';
import type { DesignCompiler } from './canvasCompilerProcesses.js';
import type { CanvasDiagnostic, SourceFiles } from '@droidex/protocol';

import { compileInput, mockCompilerThreads } from '../testing/canvasCompilerSupport.js';

// One real worker for every case that only reads its answer; the cases that
// end a worker's life own their own.
const shared = new CompilerWorker();
after(() => shared.terminate());

const STATEFUL_DESIGN: SourceFiles = {
  'main.tsx': `import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, Card } from '@droidex/design-system';
import './styles.css';
import { Counter } from './parts/Counter';

export default function Hey() {
  const [count, setCount] = useState(0);
  void createRoot;
  return (
    <Card className="flex flex-col gap-3 text-center">
      <Counter count={count} />
      <Button onClick={() => setCount(count + 1)}>Add one</Button>
    </Card>
  );
}
`,
  'parts/Counter.tsx': `export function Counter({ count }: { count: number }) {
  return <p className="counter-label">{count} so far</p>;
}
`,
  'styles.css': `.counter-label {
  letter-spacing: 0.04em;
}
`,
};

test('an import that leaves the design is refused where it is, naming the supported packages', async () => {
  const refusals: [string, string][] = [
    ['../../etc/passwd', 'unsupported_import'],
    ['/etc/passwd', 'unsupported_import'],
    ['https://cdn.example.com/widget.js', 'unsupported_import'],
    ['node:fs', 'unsupported_import'],
    ['fs', 'unsupported_import'],
    ['lodash/groupBy', 'unsupported_import'],
    ['lucide-react/dist/cjs/lucide-react.js', 'unsupported_import'],
    ['recharts/es6/index.js', 'unsupported_import'],
    ['radix-ui/dist/index.mjs', 'unsupported_import'],
    ['@radix-ui/react-primitive', 'unsupported_import'],
    ['simple-icons/icons/github.svg', 'unsupported_import'],
    ['./parts/missing', 'missing_module'],
  ];

  const diagnostics = await diagnosticsFor({
    'main.tsx': `${refusals.map(([specifier]) => `import '${specifier}';`).join('\n')}
export default function Hey() {
  return <p>hey</p>;
}
`,
  });
  assert.deepEqual(
    diagnostics.map(({ code, file, line }) => [code, file, line]),
    refusals.map(([, code], index) => [code, 'main.tsx', index + 1]),
  );
  const unsupported =
    diagnostics[refusals.findIndex(([specifier]) => specifier.startsWith('lodash'))];
  for (const supported of [
    'react',
    'react-dom/client',
    'lucide-react',
    'recharts',
    '@droidex/design-system',
  ]) {
    assert.ok(unsupported?.message.includes(supported), `names ${supported}`);
  }
});

test('aborting an in-flight compile is a cancellation, not a failure', async () => {
  const controller = new AbortController();
  const pending = shared.compile(compileInput(STATEFUL_DESIGN), controller.signal);
  controller.abort();

  await assert.rejects(pending, CompileCancelledError);
  // The worker survives its cancelled job and answers the next one.
  const next = await compile({ 'main.tsx': 'export default () => <p>Next</p>;\n' });
  assert.match(next.artifactId, /^[0-9a-f]{64}$/);
});

test('concurrent termination waits for thread exit, not a stopped acknowledgement', async (t) => {
  const threads = mockCompilerThreads(t);
  const worker = new CompilerWorker();
  const controllers = [new AbortController(), new AbortController()];
  const rejected = controllers.map((controller) =>
    assert.rejects(
      worker.compile(compileInput(STATEFUL_DESIGN), controller.signal),
      CompilerUnavailableError,
    ),
  );
  const first = worker.terminate();
  const thread = threads[0];
  assert.ok(thread);
  const second = worker.terminate();
  const completed = [false, false];
  const ending = [first, second].map((promise, index) =>
    promise.then(() => {
      completed[index] = true;
    }),
  );

  await Promise.all(rejected);
  await assert.rejects(compileStateful(worker), CompilerUnavailableError);
  for (const controller of controllers) controller.abort();
  assert.deepEqual(
    thread.requests.map((request) => request.type),
    ['compile', 'compile', 'shutdown'],
  );
  const shutdown = thread.requests.find((request) => request.type === 'shutdown');
  assert.ok(shutdown);
  thread.emit('message', { requestId: shutdown.requestId, status: 'stopped' });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(completed, [false, false], 'every caller remains pending until exit');
  assert.equal(first, second, 'termination callers share one promise');
  assert.equal(thread.terminated, false, 'an acknowledged shutdown can end gracefully');
  thread.exit();
  await Promise.all(ending);
  assert.deepEqual(completed, [true, true]);
  assert.equal(worker.terminate(), first);
  t.mock.timers.tick(2_000);
  assert.equal(thread.terminated, false, 'exit clears the shutdown grace timer');
});

for (const failure of ['thread error', 'malformed reply'] as const) {
  test(`a live compiler ${failure} retains ownership through terminate until exit`, async (t) => {
    t.mock.method(console, 'error', () => undefined);
    const threads = mockCompilerThreads(t);
    const worker = new CompilerWorker();
    const rejected = assert.rejects(compileStateful(worker), CompilerUnavailableError);
    const thread = threads[0];
    assert.ok(thread);
    if (failure === 'thread error') thread.emit('error', new Error('The compiler threw.'));
    else thread.emit('message', { status: 'not-a-compiler-reply' });
    await rejected;
    const replacement = compileStateful(worker);
    const refused = assert.rejects(replacement, CompilerUnavailableError);
    let closed = false;
    const closing = worker.terminate().then(() => {
      closed = true;
    });
    t.mock.timers.tick(2_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(threads.length, 1, 'replacement work must not start over the living thread');
    assert.equal(closed, false, 'neither the failure nor terminate() proves the thread exited');
    assert.equal(thread.terminated, true);
    thread.exit();
    await Promise.all([closing, refused]);
    assert.equal(closed, true);
    assert.equal(threads.length, 1, 'shutdown invalidates the replacement waiting for exit');
  });
}

test('the shutdown grace terminates the compiler but waits for its exit', async (t) => {
  const threads = mockCompilerThreads(t);
  const worker = new CompilerWorker();
  const rejected = assert.rejects(compileStateful(worker), CompilerUnavailableError);
  let completed = false;
  const ending = worker.terminate().then(() => {
    completed = true;
  });
  const thread = threads[0];
  assert.ok(thread);
  await rejected;

  t.mock.timers.tick(1_999);
  assert.equal(thread.terminated, false, 'the compiler gets its full cleanup grace');
  t.mock.timers.tick(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(thread.terminated, true);
  assert.equal(completed, false, 'asking a thread to terminate is not its exit');

  thread.exit();
  await ending;
  assert.equal(completed, true);
});

test('a runtime the app owns but cannot vouch for compiles nothing', async (t) => {
  // Both cases would otherwise compile: the checkout's own node_modules sits
  // beside this fixture, where node looks next, and esbuild falls back to its
  // own copy of the binary when ESBUILD_BINARY_PATH names a file that is not
  // there. That the refused worker also loads nothing, through shutdown, is
  // measured by tools/canvas-compiler-probe.ts, which owns the child's
  // environment and can trace its resolutions.
  const damaged: [string, Record<string, unknown>][] = [
    ['a file its manifest lists is gone', { 'node_modules/absent/index.js': 12 }],
    ['nothing is wrong but its binary', {}],
  ];

  for (const [reason, files] of damaged) {
    const layout = scratchDirectory(t);
    symlinkSync(resolve(import.meta.dirname, '../../node_modules'), join(layout, 'node_modules'));
    const runtime = join(layout, 'canvas-runtime');
    mkdirSync(runtime);
    writeFileSync(
      join(runtime, 'manifest.json'),
      `${JSON.stringify({ binary: 'node_modules/@esbuild/absent/bin/esbuild', files, notices: [] })}\n`,
    );

    const worker = new CompilerWorker();
    const compiling = withOwnedRuntime(runtime, () => compileStateful(worker));
    // The reason reaches a caller, so it is the one curated sentence and
    // carries no machine path, exactly like a design's own diagnostics.
    await assert.rejects(compiling, (error: unknown) => {
      assert.ok(error instanceof CompilerUnavailableError, reason);
      // The reason, not the text, is what tells the build queue that no restart
      // will repair this.
      assert.equal(error.reason, 'damaged-runtime', reason);
      assert.equal(error.message, RUNTIME_UNAVAILABLE, reason);
      assert.equal(machinePath(error.message), null, reason);
      return true;
    });

    // Shutdown is the other way into the loader, so a refused worker still has
    // to stop cleanly rather than be killed on the grace timeout.
    await worker.terminate();
    await assert.rejects(
      compileStateful(worker),
      CompilerUnavailableError,
      `${reason}, after terminating`,
    );
  }
});

test('CSS cannot make the compiler load a module from disk', async (t) => {
  // Tailwind resolves `@config` against the stylesheet's file location and then
  // requires it, and PostCSS adopts a file location from an inline source map.
  const lair = scratchDirectory(t);
  const marker = join(lair, 'executed.txt');
  writeFileSync(
    join(lair, 'evil.cjs'),
    `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\nmodule.exports = { content: [] };\n`,
  );
  const sourceMap = Buffer.from(
    JSON.stringify({
      version: 3,
      file: join(lair, 'host.css'),
      sources: [],
      names: [],
      mappings: '',
    }),
  ).toString('base64');

  const [diagnostic] = await diagnosticsFor({
    ...STATEFUL_DESIGN,
    'styles.css': `@config "./evil.cjs";\n.a { color: red; }\n/*# sourceMappingURL=data:application/json;base64,${sourceMap} */\n`,
  });

  assert.equal(diagnostic?.code, 'css_error');
  assert.equal(diagnostic?.file, 'styles.css');
  assert.equal(existsSync(marker), false, 'no host code ran');
});

test('CSS cannot reach outside the preview for a resource', async () => {
  const refused = [
    ['a plain remote url', '.a { background-image: url(https://cdn.example.com/x.png); }'],
    ['a protocol-relative url', ".a { background-image: url('//cdn.example.com/x.png'); }"],
    [
      'a remote font',
      "@font-face { font-family: X; src: url('https://cdn.example.com/x.woff2'); }",
    ],
    // The function name is escaped, which the CSS tokenizer splits in two.
    ['an escaped url function', '.a { background: \\75 rl(https://cdn.example.com/x.png); }'],
    [
      'an escaped image set',
      '.a { background: image\\2d set("https://cdn.example.com/x.png" 1x); }',
    ],
    [
      'a remote image in a set',
      '.a { background: image-set(url(https://cdn.example.com/x.png) 1x); }',
    ],
  ] as const;
  const diagnostics = await diagnosticsFor({
    ...STATEFUL_DESIGN,
    'styles.css': `${refused.map(([, css]) => css).join('\n')}\n`,
  });
  refused.forEach(([reason], index) => {
    const diagnostic = diagnostics.find((entry) => entry.line === index + 1);
    assert.equal(diagnostic?.code, 'css_error', reason);
    assert.ok(diagnostic.message.includes('cdn.example.com'), `${reason} names what it refused`);
  });
  // Written in the TSX, so it only appears in Tailwind's generated CSS.
  const [utility] = await diagnosticsFor({
    'main.tsx':
      'export default function Hey() {\n  return <p className="bg-[url(https://cdn.example.com/x.png)]">hey</p>;\n}\n',
  });
  assert.equal(utility?.code, 'css_error');
  assert.ok(utility.message.includes('cdn.example.com'));

  // Inline data is what a preview with no network can actually render, in any
  // quoting and with any spacing, and Tailwind's own syntax is untouched.
  const { html } = await compile({
    ...STATEFUL_DESIGN,
    'styles.css': `.quoted { background-image: url( "data:image/gif;base64,R0lGODlhAQABAAAAACw=" ); }
.unquoted { background-image: url(data:image/gif;base64,R0lGODlhAQABAAAAACw=); }
.set { background: image-set("data:image/gif;base64,R0lGODlhAQABAAAAACw=" 1x); }
.apply { @apply flex gap-3; color: theme(colors.red.500); }
`,
  });
  for (const name of ['quoted', 'unquoted', 'set', 'apply'])
    assert.ok(html.includes(`.${name} {`), name);
});

test('no Tailwind or PostCSS configuration is read from disk or from the design', async () => {
  const { html } = await compile({
    ...STATEFUL_DESIGN,
    'main.tsx': STATEFUL_DESIGN['main.tsx']!.replace(
      'text-center',
      'text-center text-droid-accent',
    ),
    // Shaped like a real config, and ignored: the compiler passes its own.
    'tailwind.config.cjs':
      "module.exports = { theme: { extend: { colors: { smuggled: '#ff0000' } } } };\n",
  });

  assert.equal(html.includes('smuggled'), false, 'a config in the design is not honored');
  // The repository's own tailwind.config.js defines this one; the sidecar runs
  // from the repository root, so a disk lookup would find it.
  assert.equal(/\.text-droid-accent\s*\{/.test(html), false, 'no config is found on disk');
});

test('a module cannot be loaded past the allowlist at runtime', async () => {
  // esbuild turns a template literal with a static relative prefix into a glob
  // and expands it underneath the plugins, by listing the importer's resolve
  // directory. Only a directory that does not exist keeps that off the
  // sidecar's own tree; a file resolved from outside the design is reported as
  // compile_failed, which is what must never appear here.
  const loaders = [
    'void import(globalThis.location.hash);',
    'void require(globalThis.location.hash);',
    ...['tsx', 'css', 'ts'].map(
      (extension) => 'import(`./${globalThis.location.hash}.' + extension + '`);',
    ),
  ];
  const diagnostics = await diagnosticsFor({
    'main.tsx': `${loaders.join('\n')}\nexport default function Hey() {\n  return <p>hey</p>;\n}\n`,
  });
  assert.deepEqual(
    diagnostics.map(({ code, file, line }) => [code, file, line]),
    loaders.map((_, index) => ['unsupported_import', 'main.tsx', index + 1]),
  );

  const [stylesheet] = await diagnosticsFor({
    ...STATEFUL_DESIGN,
    'styles.css': "@import 'https://cdn.example.com/reset.css';\n",
  });
  assert.equal(stylesheet?.code, 'css_error');
});

test('ending the compiler leaves no process of its own behind', async (t) => {
  if (process.platform === 'win32') return;
  // esbuild's service is killed but reaped only by the thread loop that spawned
  // it, so its PID is captured while it is alive: a <defunct> process no longer
  // matches by name.
  const others = new Set(childProcessIds());
  const worker = new CompilerWorker();
  t.after(() => worker.terminate());
  await compileStateful(worker);

  const started = childProcessIds().filter((pid) => !others.has(pid));
  assert.ok(started.length > 0, 'the bundler runs a service process');
  await worker.terminate();
  // A reaped process has no state at all; a zombie still reports one.
  for (const pid of started) assert.equal(processState(pid), '', `process ${pid} reaped`);
});

// pgrep runs directly, so the lookup itself is not one of the children.
function childProcessIds(): string[] {
  try {
    return execFileSync('pgrep', ['-P', String(process.pid)])
      .toString()
      .split('\n')
      .filter(Boolean);
  } catch {
    return []; // pgrep exits 1 when there are none
  }
}

function processState(pid: string): string {
  return shell(`ps -o stat= -p ${pid} || true`);
}

function shell(command: string): string {
  return execFileSync('/bin/sh', ['-c', command]).toString().trim();
}

/**
 * Runs `start` with `runtime` as the directory the app owns. The compiler reads
 * the variable from the environment its thread is started with, and `compile`
 * starts it before it returns, so the mutation lasts exactly that one
 * synchronous call.
 */
function withOwnedRuntime<T>(runtime: string, start: () => T): T {
  const previous = process.env.DROIDEX_CANVAS_RUNTIME_DIR;
  process.env.DROIDEX_CANVAS_RUNTIME_DIR = runtime;
  try {
    return start();
  } finally {
    if (previous === undefined) delete process.env.DROIDEX_CANVAS_RUNTIME_DIR;
    else process.env.DROIDEX_CANVAS_RUNTIME_DIR = previous;
  }
}

function scratchDirectory(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), 'droidex-canvas-compile-'));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

async function compile(files: SourceFiles): Promise<CompiledDesign> {
  return await shared.compile(compileInput(files), new AbortController().signal);
}

function compileStateful(worker: DesignCompiler): Promise<CompiledDesign> {
  return worker.compile(compileInput(STATEFUL_DESIGN), new AbortController().signal);
}

/**
 * The machine path a diagnostic must never carry, anywhere in any field, quoted
 * or not: a diagnostic reaches the model and the user, so it names design paths
 * only, and a compiler or runtime path means a machine failure is being
 * reported as the design's fault (spec §8).
 */
function machinePath(text: string): string | null {
  const roots = ['/Users/', '/home/', '/private/', '/tmp/', '/var/', 'node_modules'];
  return (
    [...roots, resolve(import.meta.dirname, '../../..')].find((root) => text.includes(root)) ?? null
  );
}

async function diagnosticsFor(files: SourceFiles): Promise<CanvasDiagnostic[]> {
  try {
    await compile(files);
  } catch (error) {
    assert.ok(error instanceof CompileFailedError, 'bad source fails the build');
    for (const diagnostic of error.diagnostics) {
      const text = `${diagnostic.code} ${diagnostic.message} ${diagnostic.file ?? ''}`;
      assert.equal(machinePath(text), null, `no machine path in ${text}`);
    }
    return error.diagnostics;
  }
  assert.fail('expected the compile to fail');
}
