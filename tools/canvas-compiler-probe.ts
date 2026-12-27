// Compiles the kit example and chart with the owned runtime, through the real
// compiler worker and its packaged environment. A small host process starts the
// worker thread as the sidecar does; the thread refuses outbound network calls
// and reports outside module resolutions through shutdown.
//
// Damaged copies have checkout modules above them to expose accidental
// fallthrough. The release verifier must refuse each tree the worker refuses;
// the isolated chart copy proves its dependency closure without that ancestor.
//
//   npm run canvas:probe                     # the staged runtime, built dist
//   npm run canvas:probe -- <path-to-.app>   # a packaged app's own resources; the
//                                            # app must allow ELECTRON_RUN_AS_NODE,
//                                            # as the release verifier's copy does

import { execFileSync, fork } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import {
  RUNTIME_UNAVAILABLE,
  type DesignCompileInput,
  type CompilerRequest,
  type CompilerResponse,
} from '../sidecar/src/canvas/compiler.js';
import { listDesignSystems, readDesignSystem } from '../sidecar/src/canvas/designSystems.js';
import type { DesignSystemRef } from '@droidex/protocol';
import { CHART_DESIGN } from '../sidecar/src/canvas/fixtures/chart.js';
import { LIBRARY_DESIGN } from '../sidecar/src/canvas/fixtures/library.js';
import { verifyCanvasRuntime } from './verifyCanvasRuntime.mjs';

const PLATFORM_PACKAGE = `@esbuild/${process.platform}-${process.arch}`;
const VENDORED_SHAPE_LICENSE = 'node_modules/victory-vendor/lib-vendor/d3-shape/LICENSE';

/** Each way a shipped runtime can be short of, or lying about, what it needs. */
const DAMAGE: [string, (runtime: string) => void, string?][] = [
  ['a transitive package', (runtime) => drop(runtime, 'node_modules/picocolors')],
  ['a chart dependency', (runtime) => drop(runtime, 'node_modules/victory-vendor')],
  ['the esbuild binary', (runtime) => drop(runtime, `node_modules/${PLATFORM_PACKAGE}/bin/esbuild`)],
  [
    "Tailwind's preflight",
    (runtime) => drop(runtime, 'node_modules/tailwindcss/lib/css/preflight.css'),
  ],
  [
    'a nested package it only links to',
    (runtime) => linkOutside(runtime, 'node_modules/fast-glob/node_modules/glob-parent'),
  ],
  [
    'a file it only links to',
    (runtime) => linkOutside(runtime, 'node_modules/picocolors/picocolors.js'),
  ],
  [
    // The tree agrees with its manifest and all supported specifiers resolve, so
    // only loading the packages finds it.
    'one file of a package PostCSS loads, with a manifest that agrees',
    (runtime) => {
      drop(runtime, 'node_modules/picocolors/picocolors.js');
      rewriteManifest(runtime, (manifest) => {
        delete manifest.files['node_modules/picocolors/picocolors.js'];
      });
    },
  ],
  [
    // The tree agrees with its manifest, so only resolving the specifiers sees it.
    'a package a compile resolves, with a manifest that agrees',
    (runtime) => {
      drop(runtime, 'node_modules/react/jsx-runtime.js');
      rewriteManifest(runtime, (manifest) => {
        delete manifest.files['node_modules/react/jsx-runtime.js'];
      });
    },
  ],
  [
    // Its entry file is still there, but startup finds a package's directory by
    // its package.json, so the copy above the runtime is the one it would read.
    'the package.json of a package with an ESM entry, with a manifest that agrees',
    (runtime) => {
      drop(runtime, 'node_modules/radix-ui/package.json');
      rewriteManifest(runtime, (manifest) => {
        delete manifest.files['node_modules/radix-ui/package.json'];
      });
    },
  ],
  [
    // The tree agrees with its manifest and startup accepts it; only a compile
    // follows the dropped subpath, to the copy above the runtime.
    'a subpath package.json only its browser graph reads, with a manifest that agrees',
    (runtime) => {
      drop(runtime, 'node_modules/react-remove-scroll-bar/constants');
      rewriteManifest(runtime, (manifest) => {
        delete manifest.files['node_modules/react-remove-scroll-bar/constants/package.json'];
      });
    },
  ],
  [
    // Removing it from both inventories leaves a consistent tree; the reviewed
    // VictoryVendor license inventory is the rule that refuses it.
    'a vendored chart license, with a manifest that agrees',
    (runtime) => {
      drop(runtime, VENDORED_SHAPE_LICENSE);
      drop(runtime, 'node_modules/victory-vendor/lib-vendor/d3-shape');
      rewriteManifest(runtime, (manifest) => {
        delete manifest.files[VENDORED_SHAPE_LICENSE];
        manifest.notices = manifest.notices.filter((notice) => notice !== VENDORED_SHAPE_LICENSE);
      });
    },
    `Canvas runtime: ${VENDORED_SHAPE_LICENSE} is missing`,
  ],
  [
    // A FIFO blocks a plain read for as long as nobody writes to it, so the
    // manifest's type is proven before its contents are.
    'a manifest that can be read at all',
    (runtime) => {
      drop(runtime, 'manifest.json');
      execFileSync('/usr/bin/mkfifo', [join(runtime, 'manifest.json')]);
    },
  ],
  [
    'a staged size for one of its files',
    (runtime) =>
      rewriteManifest(runtime, (manifest) => {
        manifest.files['node_modules/react/index.js'] = null;
      }),
  ],
  [
    // No listed file changes, so only comparing the tree to the manifest sees it.
    'nothing, but carries a node_modules nobody staged',
    (runtime) =>
      symlinkSync(
        resolve('sidecar/node_modules'),
        join(runtime, 'node_modules/tailwindcss/node_modules'),
      ),
  ],
  [
    // Finder's own file is tolerated as a regular file; as a link it is a link.
    'nothing, but wears a Finder name over a link',
    (runtime) => symlinkSync(resolve('sidecar/node_modules'), join(runtime, '.DS_Store')),
  ],
];

/**
 * Awkward spellings of a sound runtime, which have to keep working. A root
 * whose last segment is `node_modules` is the interesting one: node skips that
 * directory's own packages, so a require anchored on the configured spelling
 * rather than the canonical root would find the ancestor's instead.
 */
const AWKWARD: [string, (layout: string, runtime: string) => string][] = [
  [
    'a user opened in Finder',
    (_layout, runtime) => {
      writeFileSync(join(runtime, 'node_modules', '.DS_Store'), 'Finder metadata\n');
      return runtime;
    },
  ],
  [
    'reached as a node_modules directory',
    (layout, runtime) => {
      const alias = join(layout, 'alias', 'node_modules');
      mkdirSync(join(alias, '..'), { recursive: true });
      symlinkSync(runtime, alias);
      return alias;
    },
  ],
];

/**
 * Ways the host can name a sound runtime wrongly. The tree is intact, so the
 * release verifier accepts it and only the worker refuses; these are left out
 * of the cross-check for that reason.
 */
const MISCONFIGURED: [string, (layout: string, runtime: string) => string | null][] = [
  ['was never configured', () => null],
  ['is named relative to nothing in particular', (layout, runtime) => relative(layout, runtime)],
];

// Long enough that a cold compile on a loaded machine is never cut short, and
// short enough that a hung child fails the probe instead of waiting for a human.
const DEADLINE_MS = 120_000;

// esbuild talks to its service over a pipe and Tailwind reads files, so a
// design compile has nothing to connect to and nothing to resolve outside the
// runtime it was given. Either is a packaging defect, and the second one has to
// stay false through shutdown as well.
const CHILD_GUARD = `
import { realpathSync } from 'node:fs';
import Module from 'node:module';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

// A runtime the worker will refuse may not be a readable directory at all, and
// with nothing to compare against every absolute resolution counts as outside.
let owned = null;
try {
  owned = realpathSync(process.env.DROIDEX_CANVAS_RUNTIME_DIR) + '/';
} catch {
  owned = null;
}
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (specifier, ...rest) {
  const resolved = resolveFilename.call(this, specifier, ...rest);
  if (resolved.startsWith('/') && (owned === null || !resolved.startsWith(owned)))
    process.stderr.write('OUTSIDE ' + resolved + '\\n');
  return resolved;
};

const refuse = () => {
  throw new Error('the Canvas compiler attempted network access');
};
for (const [module, names] of [
  [net, ['connect', 'createConnection']],
  [dns, ['lookup', 'resolve']],
  [http, ['request', 'get']],
  [https, ['request', 'get']],
]) {
  for (const name of names) module[name] = refuse;
}
globalThis.fetch = refuse;
`;

// Starts the compiler thread with the guard loaded and relays its messages, as
// JSON because the packaged Node and this one can differ. It ends with the probe:
// left behind, it holds the output the release verifier waits on.
const WORKER_HOST = `
const { Worker } = require('node:worker_threads');
const [entry, guard] = process.argv.slice(2);
const worker = new Worker(entry, { execArgv: ['--import', guard] });
process.on('message', (message) => worker.postMessage(message));
worker.on('message', (message) => process.send(message));
worker.on('error', (error) => console.error(error));
worker.on('exit', (code) => { process.exitCode = code; process.disconnect?.(); });
process.on('disconnect', () => process.exit());
`;

interface ProbeTarget {
  label: string;
  runtimeDir: string;
  compilerEntry: string;
  execPath: string;
}

interface WorkerRun {
  compiled: CompilerResponse;
  answered: boolean;
  stopped: string;
  outside: string[];
}

function fail(message: string): never {
  process.stderr.write(`Canvas compiler probe failed: ${message}\n`);
  process.exit(1);
}

function probeTarget(appPath: string | undefined): ProbeTarget {
  if (appPath === undefined) {
    return {
      label: `staged ${process.arch} runtime`,
      runtimeDir: resolve('sidecar/canvas-runtime', process.arch),
      compilerEntry: resolve('sidecar/dist/compilerWorker.mjs'),
      execPath: process.execPath,
    };
  }
  const app = resolve(appPath);
  const resources = join(app, 'Contents', 'Resources');
  return {
    label: `packaged ${process.arch} app`,
    runtimeDir: join(resources, 'sidecar', 'canvas-runtime'),
    compilerEntry: join(resources, 'sidecar', 'dist', 'compilerWorker.mjs'),
    execPath: join(app, 'Contents', 'MacOS', 'DROIDEX'),
  };
}

const DROIDEX_REF: DesignSystemRef = { id: 'droidex', version: 1, mode: 'dark' };
// The probe's own example, so its content check does not follow what a kit's
// authored examples happen to say.
const PROBE_CONTENT = "You're all set";
const PROBE_EXAMPLE = `import { Button } from '@droidex/design-system';

export default function Probe() {
  return <Button>${PROBE_CONTENT}</Button>;
}
`;

function compileInput(files?: DesignCompileInput['files']): DesignCompileInput {
  return {
    kind: 'design',
    designId: 'canvas-compiler-probe',
    revisionId: 'canvas-compiler-probe',
    generation: 1,
    files: files ?? { 'main.tsx': PROBE_EXAMPLE },
    designSystem: DROIDEX_REF,
    designSystemAdherence: 'guide',
  };
}

/**
 * One compile and then a graceful shutdown through the compiler thread.
 * `runtimeDir` is what the Electron host would pass as
 * DROIDEX_CANVAS_RUNTIME_DIR; omitting it is a host that lost the variable.
 */
async function runWorker(
  target: ProbeTarget,
  runtimeDir: string | null,
  input = compileInput(),
): Promise<WorkerRun> {
  // A design compile reads nothing from the profile, so the child gets an empty
  // one rather than the machine's.
  const home = mkdtempSync(join(tmpdir(), 'canvas-compiler-probe-'));
  const guard = `data:text/javascript,${encodeURIComponent(CHILD_GUARD)}`;
  const host = join(home, 'compiler-host.cjs');
  writeFileSync(host, WORKER_HOST);
  const compiler = fork(host, [target.compilerEntry, guard], {
    execArgv: [],
    execPath: target.execPath,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: home,
      ELECTRON_RUN_AS_NODE: '1',
      DROIDEX_USER_DATA_DIR: join(home, 'profile'),
      ...(runtimeDir === null
        ? {}
        : {
            DROIDEX_CANVAS_RUNTIME_DIR: runtimeDir,
            ESBUILD_BINARY_PATH: join(runtimeDir, 'node_modules', PLATFORM_PACKAGE, 'bin', 'esbuild'),
          }),
    },
    stdio: ['ignore', 'inherit', 'pipe', 'ipc'],
  });

  let diagnostics = '';
  compiler.stderr?.on('data', (chunk: Buffer) => {
    diagnostics += chunk.toString('utf8');
  });
  const answers = new Map<number, CompilerResponse>();
  let answered = true;
  let waiting: (() => void) | null = null;
  compiler.on('message', (response: CompilerResponse) => {
    answers.set(response.requestId, response);
    waiting?.();
  });

  function answer(requestId: number, request: CompilerRequest): Promise<CompilerResponse> {
    return new Promise<CompilerResponse>((settle, reject) => {
      const deadline = setTimeout(() => {
        reject(new Error(`no answer to ${request.type} within ${String(DEADLINE_MS)}ms`));
      }, DEADLINE_MS);
      const check = (): void => {
        const response = answers.get(requestId);
        if (!response) return;
        clearTimeout(deadline);
        waiting = null;
        settle(response);
      };
      waiting = check;
      // A compiler that cannot even load its runtime dies instead of answering,
      // which `CompilerWorker` reports the same way.
      compiler.on('exit', (code, signal) => {
        clearTimeout(deadline);
        answered = false;
        settle({
          requestId,
          status: 'unavailable',
          reason: 'lost-compiler',
          message: `exited ${String(code ?? signal)}`,
        });
      });
      compiler.on('error', reject);
      compiler.send(request);
      check();
    });
  }

  try {
    const compiled = await answer(1, { type: 'compile', requestId: 1, input });
    const stopped = await answer(2, { type: 'shutdown', requestId: 2 });
    return {
      compiled,
      answered,
      stopped: stopped.status,
      outside: [
        ...new Set(
          diagnostics
            .split('\n')
            .filter((line) => line.startsWith('OUTSIDE '))
            .map((line) => line.slice('OUTSIDE '.length)),
        ),
      ],
    };
  } finally {
    compiler.kill();
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * A copy of the runtime with the checkout's own node_modules above it, so a
 * missing module is reachable from an ancestor exactly as it would be on a
 * user's machine. The copy sits under the temporary directory, which macOS
 * reaches through a link, so an intact copy also proves a linked app location
 * still compiles.
 */
function copiedLayout(target: ProbeTarget, damage: ((runtime: string) => void) | null) {
  const layout = mkdtempSync(join(tmpdir(), 'canvas-runtime-copy-'));
  symlinkSync(resolve('sidecar/node_modules'), join(layout, 'node_modules'));
  const sidecar = join(layout, 'app', 'Contents', 'Resources', 'sidecar');
  mkdirSync(join(sidecar, 'dist'), { recursive: true });
  const compilerEntry = join(sidecar, 'dist', 'compilerWorker.mjs');
  cpSync(target.compilerEntry, compilerEntry);
  const runtimeDir = join(sidecar, 'canvas-runtime');
  cpSync(target.runtimeDir, runtimeDir, { recursive: true });
  damage?.(runtimeDir);
  return { layout, target: { ...target, runtimeDir, compilerEntry } };
}

function drop(runtime: string, relative: string): void {
  rmSync(join(runtime, relative), { recursive: true, force: true });
}

interface StagedManifest {
  binary: string;
  files: Record<string, number | null>;
  notices: string[];
}

function rewriteManifest(runtime: string, change: (manifest: StagedManifest) => void): void {
  const path = join(runtime, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as StagedManifest;
  change(manifest);
  writeFileSync(path, `${JSON.stringify(manifest)}\n`);
}

/** Moves one entry out of the runtime and links to it from where it was. */
function linkOutside(runtime: string, relative: string): void {
  const outside = join(runtime, '..', `outside-${relative.replaceAll('/', '-')}`);
  renameSync(join(runtime, relative), outside);
  symlinkSync(outside, join(runtime, relative));
}

/** The self-contained artifact a preview host could load; `content` is text its example renders. */
function artifactOf(
  response: CompilerResponse,
  content: string | null = PROBE_CONTENT,
): { label: string; bytes: number } {
  if (response.status !== 'ready') fail(`the compiler answered ${response.status}`);
  const { artifactId, html } = response.design;
  const required: [string, boolean][] = [
    ['a sha256 artifact id', /^[0-9a-f]{64}$/.test(artifactId)],
    ['the preview root', html.includes('id="canvas-root"')],
    ['the example content', content === null || html.includes(content)],
    [
      'the hosted offline font',
      /droidex-canvas-preview:\/\/preview\/font\/[0-9a-f]{64}/.test(html) &&
        !html.includes('data:font/woff2;base64,'),
    ],
    ['the kit tokens', html.includes('--ds-accent')],
    ['Tailwind preflight', html.includes('box-sizing: border-box')],
    ['the bundled React', html.includes('useState')],
    ['no external reference', !/<script[^>]+src=|<link[\s/>]|url\(\s*['"]?https?:/.test(html)],
  ];
  const missing = required.filter(([, ok]) => !ok).map(([what]) => what);
  if (missing.length > 0) fail(`the artifact is missing ${missing.join(', ')}`);
  const bytes = Buffer.byteLength(html, 'utf8');
  return { label: `${artifactId} (${String(bytes)} bytes)`, bytes };
}

function assertClean(run: WorkerRun, what: string): void {
  if (run.stopped !== 'stopped') fail(`${what} did not shut down cleanly (${run.stopped})`);
  if (run.outside.length > 0)
    fail(
      `${what} resolved ${String(run.outside.length)} modules outside it, first ${run.outside[0] ?? ''}`,
    );
}

/** What a runtime the app refuses may say to a caller, and nothing else. */
function assertRefused(run: WorkerRun, what: string): void {
  if (run.compiled.status !== 'unavailable') fail(`${what} answered ${run.compiled.status}`);
  if (run.answered && run.compiled.message !== RUNTIME_UNAVAILABLE)
    fail(`${what} answered with "${run.compiled.message}" rather than the curated sentence`);
  assertClean(run, what);
}

/** The release verifier's reason for refusing this tree, if any. */
function releaseVerifierFailure(runtimeDir: string): string | null {
  try {
    verifyCanvasRuntime(runtimeDir, process.arch);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const target = probeTarget(process.argv[2]);
for (const path of [target.runtimeDir, target.compilerEntry, target.execPath]) {
  if (!existsSync(path)) fail(`${path} is missing`);
}
try {
  verifyCanvasRuntime(target.runtimeDir, process.arch);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

if (existsSync(join(target.runtimeDir, 'node_modules/lucide-react/dist/cjs')))
  fail('the runtime still carries unused Lucide CJS');
const notices: string[] = JSON.parse(
  readFileSync(join(target.runtimeDir, 'manifest.json'), 'utf8'),
).notices;
if (!notices.includes('node_modules/lucide-react/LICENSE'))
  fail('the runtime is missing the Lucide license notice');

// The presets are listed from an empty profile, so no user kit joins them.
process.env.DROIDEX_HISTORY_DIR = mkdtempSync(join(tmpdir(), 'canvas-compiler-probe-kits-'));
const presets = (await listDesignSystems()).filter((summary) => summary.kind === 'preset');
rmSync(process.env.DROIDEX_HISTORY_DIR, { recursive: true, force: true });
if (!presets.some((preset) => preset.id === DROIDEX_REF.id)) fail('DROIDEX is not a preset');

const kitArtifacts: { label: string; bytes: number }[] = [];
for (const { id, version } of presets) {
  for (const mode of ['light', 'dark'] as const) {
    const ref: DesignSystemRef = { id, version, mode };
    const kit = await readDesignSystem(ref);
    const example = kit.examples['cover.tsx'];
    if (example === undefined) fail(`${id} ships no cover`);
    const notices = Object.keys(kit.files).filter((name) => /^fonts\/.+-OFL\.txt$/.test(name));
    if (notices.length === 0) fail(`${id} ships no font notice`);
    for (const name of notices) {
      if (!kit.files[name]?.includes('SIL OPEN FONT LICENSE')) fail(`${id} ships an empty ${name}`);
    }
    const input = { ...compileInput(), files: { 'main.tsx': example }, designSystem: ref };
    const shipped = await runWorker(target, target.runtimeDir, input);
    assertClean(shipped, target.label);
    const lucideIcon = /import \{\s*(\w+)[^}]*\} from 'lucide-react'/.exec(example)?.[1];
    if (
      shipped.compiled.status !== 'ready' ||
      (lucideIcon !== undefined && !shipped.compiled.design.html.includes(`"${lucideIcon}"`))
    )
      fail(`${id}/${mode} did not bundle its named Lucide icon`);
    const artifact = artifactOf(shipped.compiled, null);
    kitArtifacts.push(artifact);
    process.stdout.write(
      `Compiled ${id}/${mode} offline from ${target.label}: ${artifact.label}\n`,
    );
  }
}
const kitBytes = kitArtifacts[0]?.bytes;
if (kitBytes === undefined) fail('no kit example compiled');

const chart = await runWorker(target, target.runtimeDir, compileInput(CHART_DESIGN));
assertClean(chart, `${target.label} chart`);
const chartArtifact = artifactOf(chart.compiled, 'Weekly visits');
process.stdout.write(
  `Compiled the chart offline from the ${target.label}: ${chartArtifact.label}; ` +
    `artifact delta ${String(chartArtifact.bytes - kitBytes)} bytes versus the kit example.\n`,
);

const library = await runWorker(target, target.runtimeDir, compileInput(LIBRARY_DESIGN));
assertClean(library, `${target.label} component library`);
const libraryArtifact = artifactOf(library.compiled, 'Invite teammates');
process.stdout.write(
  `Compiled the Radix, cva and cn design offline from the ${target.label}: ${libraryArtifact.label}\n`,
);

const isolated = copiedLayout(target, null);
drop(isolated.layout, 'node_modules');
const isolatedChart = await runWorker(isolated.target, isolated.target.runtimeDir, compileInput(CHART_DESIGN));
const isolatedLibrary = await runWorker(isolated.target, isolated.target.runtimeDir, compileInput(LIBRARY_DESIGN));
rmSync(isolated.layout, { recursive: true, force: true });
assertClean(isolatedChart, 'an isolated chart runtime');
assertClean(isolatedLibrary, 'an isolated component library runtime');
if (artifactOf(isolatedChart.compiled, 'Weekly visits').label !== chartArtifact.label)
  fail('the isolated chart compiled a different artifact');
if (artifactOf(isolatedLibrary.compiled, 'Invite teammates').label !== libraryArtifact.label)
  fail('the isolated component library compiled a different artifact');
process.stdout.write(
  `An isolated runtime compiled the same chart and component library: ${chartArtifact.label}, ${libraryArtifact.label}\n`,
);

const copied = copiedLayout(target, null);
const intact = await runWorker(copied.target, copied.target.runtimeDir);
rmSync(copied.layout, { recursive: true, force: true });
assertClean(intact, 'an intact copy');
process.stdout.write(`An intact copy under a linked path compiled: ${artifactOf(intact.compiled).label}\n`);

for (const [what, damage, expectedFailure] of DAMAGE) {
  const { layout, target: damaged } = copiedLayout(target, damage);
  const verifierFailure = releaseVerifierFailure(damaged.runtimeDir);
  // The component library reads the most of the browser graph.
  const run = await runWorker(damaged, damaged.runtimeDir, compileInput(LIBRARY_DESIGN));
  rmSync(layout, { recursive: true, force: true });
  assertRefused(run, `a runtime missing ${what}`);
  if (verifierFailure === null) fail(`the release verifier would ship a runtime missing ${what}`);
  if (expectedFailure !== undefined && verifierFailure !== expectedFailure)
    fail(`the release verifier refused ${what} for ${verifierFailure}, not ${expectedFailure}`);
  process.stdout.write(`A runtime missing ${what} is refused by both, and loaded nothing.\n`);
}

for (const [how, configure] of AWKWARD) {
  const { layout, target: sound } = copiedLayout(target, null);
  const run = await runWorker(sound, configure(layout, sound.runtimeDir));
  rmSync(layout, { recursive: true, force: true });
  assertClean(run, `a runtime ${how}`);
  process.stdout.write(`A runtime ${how} compiled: ${artifactOf(run.compiled).label}\n`);
}

for (const [how, configure] of MISCONFIGURED) {
  const { layout, target: sound } = copiedLayout(target, null);
  const run = await runWorker(sound, configure(layout, sound.runtimeDir));
  const verifierFailure = releaseVerifierFailure(sound.runtimeDir);
  rmSync(layout, { recursive: true, force: true });
  assertRefused(run, `a runtime that ${how}`);
  if (verifierFailure !== null) fail(`the release verifier refused a sound runtime that ${how}`);
  process.stdout.write(`A runtime that ${how} compiled nothing and loaded nothing.\n`);
}
