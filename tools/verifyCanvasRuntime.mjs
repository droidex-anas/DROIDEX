// What a packaged Canvas runtime must contain, checked the same way by the
// macOS release verifier and by the compiler probe. The release gate must not
// bless a tree the app will refuse at launch, so the rule here is the one
// sidecar/src/canvas/canvasRuntime.ts enforces at startup: the tree is exactly
// what staging produced, every entry listed in the manifest at the staged size
// and nothing else, with no symbolic link inside it. The runtime's own location
// may be reached through a link, which is why it is canonicalised first.
//
// Two implementations of one rule, because the sidecar bundle may not import a
// build tool and this tool may not depend on tsx. canvas-compiler-probe.ts runs
// both against every damaged fixture and fails if they ever disagree.

import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import process from 'node:process';

/** Also read by sidecar/src/canvas/canvasRuntime.ts, which owns its contract. */
export const CANVAS_RUNTIME_MANIFEST = 'manifest.json';

const EXECUTABLE_ARCH = {
  darwin: { x64: 0x01000007, arm64: 0x0100000c },
  linux: { x64: 62, arm64: 183 },
  win32: { x64: 0x8664, arm64: 0xaa64 },
};
// victory-vendor embeds these distributions without their package manifests.
// Keep their reviewed notice inventory when pruning its browser module graph.
const VICTORY_VENDOR_LICENSES = [
  'd3-array',
  'd3-color',
  'd3-ease',
  'd3-format',
  'd3-interpolate',
  'd3-path',
  'd3-scale',
  'd3-shape',
  'd3-time',
  'd3-time-format',
  'd3-timer',
  'd3-voronoi',
  'internmap',
];

// The Radix primitives a design may import, and the packages that state their
// license only in their README; the sidecar reads the same file.
const RUNTIME_PACKAGES = JSON.parse(
  readFileSync(new URL('../sidecar/src/canvas/designRuntimePackages.json', import.meta.url), 'utf8'),
);

/** Staged as those packages' notices; also read by tools/stage-canvas-runtime.mjs. */
export const README_LICENSES = new Set(RUNTIME_PACKAGES.readmeLicenses);

// RUNTIME_SPECIFIERS and ANCHOR_FILE in sidecar/src/canvas/canvasRuntime.ts. A
// tree can agree with its own manifest and still be short of what a compile
// needs, so the gate resolves all declared specifiers and loads the four the
// compiler calls into: resolving a package says nothing about whether its own
// dependencies are there. `postcss-value-parser` arrives through Tailwind, and
// the packages a design imports are read as files by esbuild rather than required.
const ANCHOR_FILE = 'canvas-runtime.js';
const LOADED_SPECIFIERS = ['esbuild', 'postcss', 'tailwindcss', 'tailwindcss-animate'];

// Long enough for a cold load of the staged runtime, and the point at which a
// package that never finishes loading is killed rather than waited for.
const LOAD_TIMEOUT_MS = 60_000;

// FINDER_METADATA in sidecar/src/canvas/canvasRuntime.ts: Finder writes it into
// any directory a user opens and the app's signature omits it, so the runtime
// tolerates it as a regular file and nothing else.
const FINDER_METADATA = '.DS_Store';
const COMPILER_SPECIFIERS = [
  'esbuild',
  'postcss',
  'postcss-value-parser',
  'tailwindcss',
  'tailwindcss-animate',
];
// DESIGN_PACKAGE_ENTRIES in sidecar/src/canvas/designPackages.ts.
const DESIGN_ENTRIES = [
  'react',
  'react/jsx-runtime',
  'react-dom/client',
  'lucide-react/dist/esm/lucide-react.js',
  'recharts/es6/index.js',
  'simple-icons/index.mjs',
  'radix-ui/dist/index.mjs',
  ...RUNTIME_PACKAGES.radixPrimitives.map((name) => `@radix-ui/react-${name}/dist/index.mjs`),
  '@radix-ui/react-icons/dist/react-icons.esm.js',
  'class-variance-authority/dist/index.mjs',
  'clsx/dist/clsx.mjs',
  'tailwind-merge/dist/bundle-mjs.mjs',
];
// FILE_ENTRY in canvasRuntime.ts: an exports map may hide these from
// `require`, so they are found at their path inside the runtime.
const FILE_ENTRY = /\.m?js$/;

/**
 * Throws on the first thing wrong with the runtime at `runtimePath`, which must
 * be the tree staging produced and must carry `arch`'s esbuild binary and no
 * other architecture's.
 */
export function verifyCanvasRuntime(runtimePath, arch, platform = process.platform) {
  if (!EXECUTABLE_ARCH[platform]?.[arch]) fail(`${platform}/${arch} is not a packaged runtime`);
  const root = realpathSync(runtimePath);
  // Its type before its contents: reading a FIFO named manifest.json blocks for
  // as long as nobody writes to it, and the gate would hang rather than refuse.
  const manifestPath = join(root, CANVAS_RUNTIME_MANIFEST);
  if (!lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile())
    fail(`${CANVAS_RUNTIME_MANIFEST} is not a regular file`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

  // Only these two are exempt from a staged size: the first describes the rest,
  // and code signing rewrites the second while packaging. A `null` anywhere in
  // `files` is a damaged manifest, not a third exemption.
  const sizes = new Map([
    [CANVAS_RUNTIME_MANIFEST, null],
    [manifest.binary, null],
  ]);
  for (const [path, bytes] of Object.entries(manifest.files)) {
    if (typeof bytes !== 'number') fail(`${path} has no staged size`);
    sizes.set(path, bytes);
  }
  const directories = new Set();
  for (const path of sizes.keys())
    for (let cut = path.indexOf('/'); cut !== -1; cut = path.indexOf('/', cut + 1))
      directories.add(path.slice(0, cut));
  const found = new Set();
  walk(root, '', sizes, directories, found);
  for (const path of sizes.keys()) if (!found.has(path)) fail(`${path} is missing`);

  verifyNotices(manifest);

  const modulesPath = join(root, 'node_modules');

  // Code signing rewrites the binary while packaging, so the manifest records
  // no size for it; being there, executable and this architecture's is the
  // contract.
  const binaryPath = join(root, manifest.binary);
  if (platform !== 'win32' && (statSync(binaryPath).mode & 0o111) === 0)
    fail(`${manifest.binary} is not executable`);
  assertExecutableArchitecture(binaryPath, platform, arch);

  const platformPackage = `${platform}-${arch}`;
  if (existsSync(join(modulesPath, '@esbuild'))) {
    for (const entry of readdirSync(join(modulesPath, '@esbuild'))) {
      if (entry !== platformPackage)
        fail(`the ${entry} esbuild binary ships alongside the ${platformPackage} one`);
    }
  }

  verifyBrowserGraph(root, proveLoadable(root, manifest.binary));
}


/** Architecture check without the host `file` tool, which Windows does not ship. */
export function assertExecutableArchitecture(binaryPath, platform, arch) {
  const expected = EXECUTABLE_ARCH[platform]?.[arch];
  if (!expected) throw new Error(`${platform}/${arch} is not a packaged runtime`);
  const bytes = readFileSync(binaryPath);
  let actual;
  if (platform === 'darwin') {
    if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0xfeedfacf)
      throw new Error(`${binaryPath} is not a 64-bit Mach-O executable`);
    actual = bytes.readUInt32LE(4);
  } else if (platform === 'linux') {
    if (
      bytes.length < 20 ||
      bytes[0] !== 0x7f ||
      bytes.toString('latin1', 1, 4) !== 'ELF' ||
      bytes[4] !== 2 ||
      bytes[5] !== 1
    )
      throw new Error(`${binaryPath} is not a 64-bit little-endian ELF executable`);
    actual = bytes.readUInt16LE(18);
  } else {
    if (bytes.length < 0x40 || bytes.toString('latin1', 0, 2) !== 'MZ')
      throw new Error(`${binaryPath} is not a Windows executable`);
    const peOffset = bytes.readUInt32LE(0x3c);
    if (bytes.length < peOffset + 6 || bytes.toString('latin1', peOffset, peOffset + 4) !== 'PE\0\0')
      throw new Error(`${binaryPath} is not a Windows executable`);
    actual = bytes.readUInt16LE(peOffset + 4);
  }
  if (actual !== expected)
    throw new Error(`${binaryPath} is not the ${platform}/${arch} executable`);
}

function loadProbeEnvironment(root, binary) {
  const env = { ESBUILD_BINARY_PATH: join(root, binary) };
  if (process.platform === 'win32') {
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  } else {
    env.PATH = '/usr/bin:/bin';
  }
  return env;
}

function isNotice(path) {
  return /^(?:LICEN[CS]E|NOTICE)(?:$|[.-])/i.test(path.slice(path.lastIndexOf('/') + 1));
}

function isLicense(path) {
  return /^LICEN[CS]E(?:$|[.-])/i.test(path.slice(path.lastIndexOf('/') + 1));
}

function verifyNotices(manifest) {
  const files = new Set(Object.keys(manifest.files));
  const expected = [...files]
    .filter((path) => isNotice(path) || README_LICENSES.has(path))
    .sort();
  if (JSON.stringify(manifest.notices) !== JSON.stringify(expected))
    fail('manifest.json has an incomplete license and notice inventory');

  const packages = [...files].filter((path) => path.endsWith('/package.json'));
  const packageSet = new Set(packages);
  const licenses = expected.filter((path) => isLicense(path) || README_LICENSES.has(path));
  for (const packagePath of packages) {
    let directory = packagePath.slice(0, -'/package.json'.length);
    if (directory.startsWith('node_modules/@esbuild/')) {
      if (!files.has('node_modules/esbuild/LICENSE.md')) fail(`${directory} has no esbuild license`);
      continue;
    }
    const ownPackage = directory;
    while (directory.startsWith('node_modules/')) {
      if (
        packageSet.has(`${directory}/package.json`) &&
        licenses.some(
          (path) =>
            path.startsWith(`${directory}/`) && !path.slice(directory.length + 1).includes('/'),
        )
      )
        break;
      directory = directory.slice(0, directory.lastIndexOf('/'));
    }
    if (!directory.startsWith('node_modules/')) fail(`${ownPackage} has no staged license`);
  }
  for (const name of VICTORY_VENDOR_LICENSES) {
    const path = `node_modules/victory-vendor/lib-vendor/${name}/LICENSE`;
    if (files.has('node_modules/victory-vendor/package.json') && !files.has(path))
      fail(`${path} is missing`);
  }
}

/**
 * Proves the pinned packages load and returns the file each design entry
 * resolves to: resolves every specifier and `require`s the four the compiler
 * calls into, in a child, so a package that throws cannot
 * take the gate down, one that never finishes is killed, and the gate's own
 * module cache stays clean. It says nothing about what those packages contain —
 * the manifest sizes are the only account of that — and the resolution trace
 * covers the CommonJS loader the three use, not every way code can be loaded.
 * The
 * runtime's JavaScript is the same for both architectures — only
 * `@esbuild/<platform>-<arch>` differs, and its Mach-O check is separate — so
 * naming the staged binary outright keeps esbuild from looking for a platform
 * package by name. None of the three starts a process at load, so the foreign
 * binary is never run.
 */
function proveLoadable(root, binary) {
  const probe = spawnSync(process.execPath, ['--input-type=module', '--eval', LOAD_PROBE, root], {
    encoding: 'utf8',
    timeout: LOAD_TIMEOUT_MS,
    // SIGTERM is catchable and `spawnSync` waits for the child after sending
    // it, so a package that handles the signal and keeps its loop alive would
    // hold the gate open for as long as it liked. This child is disposable.
    killSignal: 'SIGKILL',
    // Nothing ambient may add a module path or a loader to this child.
    env: loadProbeEnvironment(root, binary),
  });
  if (probe.status === 0) return JSON.parse(probe.stdout);
  if (probe.error?.code === 'ETIMEDOUT')
    fail(`its packages did not load within ${String(LOAD_TIMEOUT_MS)}ms`);
  const reason =
    probe.stderr?.trim() || `the load probe ended as ${String(probe.status ?? probe.signal)}`;
  fail(reason.split('\n')[0]);
}

const LOAD_PROBE = `
import { existsSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { resolve as resolvePath, sep } from 'node:path';

const root = process.argv[1];
const inside = resolvePath(root, 'node_modules') + sep;
const insideComparable = process.platform === 'win32' ? inside.toLowerCase() : inside;
const insideRuntime = (file) => {
  const normalized = resolvePath(file);
  const comparable = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  return comparable.startsWith(insideComparable);
};
const refuse = (reason) => {
  process.stderr.write(reason + '\\n');
  process.exit(1);
};

// What CommonJS resolution reaches, which is what these three packages use. It
// is not a sandbox: an \`import()\` goes through the ESM loader and a new Worker
// has its own, and neither is seen here. It catches a pinned package reaching
// outside the runtime through \`require\`, not a package rewritten to avoid it.
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (specifier, ...rest) {
  const resolved = resolveFilename.call(this, specifier, ...rest);
  if (resolvePath(resolved) === resolved && !insideRuntime(resolved))
    refuse(specifier + ' resolves outside the runtime, to ' + resolved);
  return resolved;
};

const runtimeRequire = createRequire(root + '/' + ${JSON.stringify(ANCHOR_FILE)});
const fileEntry = ${String(FILE_ENTRY)};
// resolveEntry in canvasRuntime.ts: a file entry is read inside the directory
// of the package.json \`require\` would find for its package.
const packageName = (specifier) =>
  specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
const packageDirectory = (name) => {
  const modules = runtimeRequire.resolve
    .paths(name)
    ?.find((directory) => existsSync(directory + '/' + name + '/package.json'));
  return modules === undefined ? null : modules + '/' + name;
};
const resolveEntry = (specifier) => {
  if (fileEntry.test(specifier)) {
    const name = packageName(specifier);
    const directory = packageDirectory(name);
    const file = directory === null ? null : directory + specifier.slice(name.length);
    if (file === null || !existsSync(file)) refuse(specifier + ' does not resolve');
    if (!insideRuntime(file)) refuse(specifier + ' resolves outside the runtime, to ' + file);
    return file;
  }
  try {
    return runtimeRequire.resolve(specifier);
  } catch {
    refuse(specifier + ' does not resolve');
  }
};
for (const specifier of ${JSON.stringify(COMPILER_SPECIFIERS)}) resolveEntry(specifier);
const designFiles = ${JSON.stringify(DESIGN_ENTRIES)}.map(resolveEntry);
for (const specifier of ${JSON.stringify(LOADED_SPECIFIERS)}) {
  try {
    runtimeRequire(specifier);
  } catch (error) {
    refuse(specifier + ' could not be loaded: ' + error.message);
  }
}
process.stdout.write(JSON.stringify(designFiles));
`;

/**
 * Bundles every export of each design entry, as staging chose the files, and
 * refuses any module the bundle reads from outside the runtime: a package's own
 * imports walk on to ancestor node_modules when staging left a file out, and
 * only a compile follows them. The sidecar's esbuild runs it, so the other
 * architecture's binary is never run.
 */
function verifyBrowserGraph(root, designFiles) {
  const esbuild = createRequire(new URL('../sidecar/package.json', import.meta.url))('esbuild');
  const entries = 'canvas-runtime-entries.js';
  let build;
  try {
    build = esbuild.buildSync({
      stdin: {
        contents: designFiles
          .map((file, index) => `export * as entry${String(index)} from ${JSON.stringify(file)};`)
          .join('\n'),
        resolveDir: root,
        sourcefile: entries,
      },
      absWorkingDir: root,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      target: 'es2022',
      define: { 'process.env.NODE_ENV': '"production"' },
      write: false,
      metafile: true,
      logLevel: 'silent',
    });
  } catch (error) {
    fail(`its browser entries do not bundle: ${error.errors?.[0]?.text ?? String(error)}`);
  }
  const inside = join(root, 'node_modules') + sep;
  for (const input of Object.keys(build.metafile.inputs)) {
    const file = resolve(root, input);
    if (input !== entries && !file.startsWith(inside))
      fail(`its browser entries import ${file}, outside the runtime`);
  }
}

function walk(root, within, sizes, directories, found) {
  for (const entry of readdirSync(join(root, within), { withFileTypes: true })) {
    const path = within === '' ? entry.name : `${within}/${entry.name}`;
    if (entry.isSymbolicLink()) fail(`${path} is a symbolic link`);
    if (entry.isDirectory()) {
      if (!directories.has(path)) fail(`${path} is not part of the runtime`);
      walk(root, path, sizes, directories, found);
      continue;
    }
    if (!entry.isFile()) fail(`${path} is not a regular file`);
    if (entry.name === FINDER_METADATA) continue;
    if (!sizes.has(path)) fail(`${path} is not part of the runtime`);
    found.add(path);
    const bytes = sizes.get(path);
    if (bytes === null) continue;
    const size = statSync(join(root, path)).size;
    if (size !== bytes) fail(`${path} is ${String(size)} bytes, not the staged ${String(bytes)}`);
  }
}

function fail(message) {
  throw new Error(`Canvas runtime: ${message}`);
}

/**
 * Compiles the design kit's example inside `appPath`, for the architecture this
 * machine can run. The other one's runtime is verified by inspection and never
 * executed: running it under Rosetta would not be the measurement it looks
 * like.
 */
export function probeCanvasCompiler(appPath, arch) {
  if (arch !== process.arch) return `Canvas compiler for ${arch} verified by inspection only.\n`;
  return execFileSync(
    process.execPath,
    ['--import', 'tsx', 'tools/canvas-compiler-probe.ts', appPath],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
}
