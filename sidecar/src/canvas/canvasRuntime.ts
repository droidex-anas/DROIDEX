// Where the design compiler's own packages come from: esbuild, Tailwind and its
// animation plugin, PostCSS and the packages a design imports.
//
// A checkout resolves them from this module's own directory, which is
// `sidecar/src/canvas` under tsx and `sidecar/dist` once built, so development
// compiles against the sidecar's node_modules. A packaged app sets
// DROIDEX_CANVAS_RUNTIME_DIR to the runtime it ships under
// resources/sidecar/canvas-runtime (electron/main.cjs).
//
// Node resolution is nearest-first but not bounded: it also walks ancestor
// node_modules, NODE_PATH and the user's own global folders, and a transitive
// `require` inside a package cannot be intercepted. The boundary is therefore
// that the tree is exactly what staging produced — every entry in it listed in
// the manifest at the staged size, and nothing else, because an entry nobody
// listed changes resolution without touching a listed file. `startCanvasRuntime`
// checks that, then loads, and is the only place that does either; the require
// it loads through is the one the check resolved with, and the one a design
// resolves through, so no two anchors can disagree about where a package comes
// from.

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as esbuild from 'esbuild';
import type * as postcssModule from 'postcss';
import type * as tailwindModule from 'tailwindcss';
import { DESIGN_PACKAGE_ENTRIES, packageName } from './designPackages.js';
import runtimePackages from './designRuntimePackages.json' with { type: 'json' };

/** The runtime the app owns, or null when a checkout resolves its own. */
export const ownedCanvasRuntimeDir = process.env.DROIDEX_CANVAS_RUNTIME_DIR ?? null;

/** Written by tools/stage-canvas-runtime.mjs; tools/verifyCanvasRuntime.mjs reads it too. */
const MANIFEST_FILE = 'manifest.json';
const RUNTIME_MODULES = 'node_modules';

// The anchor need not exist: node looks for `node_modules` beside a module and
// then above it, so naming a file inside the runtime starts the lookup there.
const ANCHOR_FILE = 'canvas-runtime.js';

// The one entry staging never places that the runtime tolerates: Finder writes
// it into any directory a user opens, and the app's own signature omits it, so
// refusing it would disable Canvas over a still-valid app.
const FINDER_METADATA = '.DS_Store';

/**
 * Every specifier a compile resolves: the packages the compiler itself calls
 * into, the value parser Tailwind shares with it, and the entry of each package
 * a design may import (`designPackages.ts`).
 */
const RUNTIME_SPECIFIERS: readonly string[] = [
  'esbuild',
  'postcss',
  'postcss-value-parser',
  'tailwindcss',
  'tailwindcss-animate',
  ...DESIGN_PACKAGE_ENTRIES.values(),
];

// An entry naming a file is read at its path inside the package `require`
// would find: most packages export their ESM entry to `import` only, so
// `require` cannot name it.
const FILE_ENTRY = /\.m?js$/;

// Packages that ship no license file and state their license in the README.
const README_LICENSES: ReadonlySet<string> = new Set(runtimePackages.readmeLicenses);

// victory-vendor embeds these distributions without their package manifests.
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

/** The packages the compiler calls into, and the resolver a design gets. */
export interface CanvasCompilerRuntime {
  esbuild: typeof esbuild;
  postcss: typeof postcssModule.default;
  tailwindcss: typeof tailwindModule.default;
  /** The Tailwind plugin behind `animate-in`, `fade-in-0` and the other enter and exit classes. */
  tailwindcssAnimate: TailwindPlugin;
  /** The absolute file one supported import resolves to, inside this runtime. */
  resolve(specifier: string): string;
  /** The canonical node_modules every module a compile loads must sit in, or null in a checkout. */
  ownedModules: string | null;
}

/** A compile reached a module outside the owned runtime: staging left out a file it needs. */
export class DamagedRuntimeError extends Error {}

type TailwindPlugin = NonNullable<tailwindModule.Config['plugins']>[number];

let started: CanvasCompilerRuntime | null = null;

/**
 * Checks the runtime and loads it, returning what is wrong with it or null. The
 * compiler worker calls this before it accepts a request, so a design never
 * meets a missing package and nothing is loaded from a runtime that was
 * refused. `null` is a checkout, which only has to resolve.
 */
export function startCanvasRuntime(runtimeDir: string | null): string | null {
  if (runtimeDir === null) {
    const stranded = strandedRuntime();
    return stranded ?? load(createRequire(join(moduleDirectory(), ANCHOR_FILE)), null);
  }
  // The host derives this from its own resources, so anything relative is a
  // malformed host rather than a tree to go looking for from the cwd.
  if (!isAbsolute(runtimeDir)) return `${runtimeDir} is not an absolute path`;

  let root;
  try {
    // Canonical once, and used for everything after: a runtime under a linked
    // path still works, and the check and the loader cannot pick different
    // search paths from two spellings of the same place.
    root = realpathSync(runtimeDir);
  } catch {
    return `${MANIFEST_FILE} could not be read`;
  }

  const manifest = readManifest(root);
  if (typeof manifest === 'string') return manifest;
  const fault =
    unstagedEntry(root, manifest) ??
    missingNotice(manifest) ??
    unexecutableBinary(root, manifest.binary);
  if (fault !== null) return fault;

  return load(createRequire(join(root, ANCHOR_FILE)), join(root, RUNTIME_MODULES));
}

/** The started runtime. Only a compiler that started one compiles. */
export function canvasRuntime(): CanvasCompilerRuntime {
  if (started === null) throw new Error('The Canvas runtime was never started.');
  return started;
}

/**
 * Releases the service process esbuild started, so it is never left to the
 * destruction of the compiler's handles. A runtime that was refused started
 * nothing, and cleanup may not be what loads it.
 */
export async function stopCanvasRuntime(): Promise<void> {
  await started?.esbuild.stop();
}

/**
 * The esbuild binary the app owns, or null when esbuild finds the one beside
 * its own package. The compiler receives it as `ESBUILD_BINARY_PATH`, so a
 * packaged compile never consults a checkout path and never downloads one. It
 * is an argument to a spawn rather than a resolution anchor, and the compiler
 * refuses to start at all if the runtime it names is not sound.
 */
export function ownedEsbuildBinary(): string | null {
  if (ownedCanvasRuntimeDir === null) return null;
  const platformPackage = `@esbuild/${process.platform}-${process.arch}`;
  if (process.platform === 'win32') {
    return join(ownedCanvasRuntimeDir, RUNTIME_MODULES, platformPackage, 'esbuild.exe');
  }
  return join(ownedCanvasRuntimeDir, RUNTIME_MODULES, platformPackage, 'bin', 'esbuild');
}

/** Resolves every specifier through one require, then loads through the same. */
function load(runtimeRequire: NodeJS.Require, modules: string | null): string | null {
  for (const specifier of RUNTIME_SPECIFIERS) {
    let resolved;
    try {
      resolved = resolveEntry(runtimeRequire, specifier);
    } catch {
      return `${specifier} does not resolve`;
    }
    // A checkout resolves into `sidecar/node_modules`, which is where it lives.
    if (modules !== null && !resolved.startsWith(`${modules}${sep}`))
      return `${specifier} resolves outside the runtime`;
  }
  try {
    started = {
      esbuild: runtimeRequire('esbuild') as typeof esbuild,
      postcss: runtimeRequire('postcss') as typeof postcssModule.default,
      tailwindcss: runtimeRequire('tailwindcss') as typeof tailwindModule.default,
      tailwindcssAnimate: runtimeRequire('tailwindcss-animate') as TailwindPlugin,
      resolve: (specifier) => resolveEntry(runtimeRequire, specifier),
      ownedModules: modules,
    };
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return null;
}

function resolveEntry(runtimeRequire: NodeJS.Require, specifier: string): string {
  if (!FILE_ENTRY.test(specifier)) return runtimeRequire.resolve(specifier);
  const name = packageName(specifier);
  const directory = packageDirectory(runtimeRequire, name);
  const file = directory === null ? null : join(directory, specifier.slice(name.length + 1));
  if (file === null || !existsSync(file)) throw new Error(`${specifier} does not resolve`);
  return file;
}

/**
 * The directory `require` would load package `name` from, or null. Found by
 * its package.json rather than resolved, because an exports map may hide both
 * that file and the entry a design needs.
 */
export function packageDirectory(runtimeRequire: NodeJS.Require, name: string): string | null {
  const modules = runtimeRequire.resolve
    .paths(name)
    ?.find((directory) => existsSync(join(directory, name, 'package.json')));
  return modules === undefined ? null : join(modules, name);
}

/**
 * The first entry in the tree that staging did not put there, or the first
 * staged file that is not there. The tree is compared to the manifest rather
 * than the manifest to the tree: an entry nobody listed — a nested
 * `node_modules` link, say — changes resolution without touching a listed file,
 * so walking only the listed paths cannot establish what the tree is.
 */
function unstagedEntry(root: string, manifest: RuntimeManifest): string | null {
  // The manifest and the binary are staged but carry no size: the first
  // describes the rest, and code signing rewrites the second while packaging.
  const sizes = new Map<string, number | null>([
    [MANIFEST_FILE, null],
    [manifest.binary, null],
  ]);
  for (const [path, bytes] of Object.entries(manifest.files)) {
    if (typeof bytes !== 'number') return `${path} has no staged size`;
    sizes.set(path, bytes);
  }
  const directories = new Set<string>();
  for (const path of sizes.keys())
    for (let cut = path.indexOf('/'); cut !== -1; cut = path.indexOf('/', cut + 1))
      directories.add(path.slice(0, cut));

  const found = new Set<string>();
  const fault = walkRuntime(root, '', sizes, directories, found);
  if (fault !== null) return fault;
  const absent = [...sizes.keys()].find((path) => !found.has(path));
  return absent === undefined ? null : `${absent} is missing`;
}

function walkRuntime(
  root: string,
  within: string,
  sizes: Map<string, number | null>,
  directories: ReadonlySet<string>,
  found: Set<string>,
): string | null {
  let entries;
  try {
    entries = readdirSync(join(root, within), { withFileTypes: true });
  } catch {
    return `${within || RUNTIME_MODULES} could not be read`;
  }
  for (const entry of entries) {
    const path = within === '' ? entry.name : `${within}/${entry.name}`;
    // A directory entry is described as it is, not as what it points at, so a
    // link is a link here whatever it leads to.
    if (entry.isSymbolicLink()) return `${path} is a symbolic link`;
    if (entry.isDirectory()) {
      if (!directories.has(path)) return `${path} is not part of the runtime`;
      const nested = walkRuntime(root, path, sizes, directories, found);
      if (nested !== null) return nested;
      continue;
    }
    if (!entry.isFile()) return `${path} is not a regular file`;
    if (entry.name === FINDER_METADATA) continue;
    const bytes = sizes.get(path);
    if (bytes === undefined) return `${path} is not part of the runtime`;
    found.add(path);
    if (bytes === null) continue;
    const size = statSync(join(root, path)).size;
    if (size !== bytes) return `${path} is ${String(size)} bytes, not ${String(bytes)}`;
  }
  return null;
}

function unexecutableBinary(root: string, binary: string): string | null {
  // The walk has already found it, as a regular file inside the runtime. Windows
  // has no executable mode bits; there, presence as a regular file is the contract.
  if (process.platform === 'win32') return null;
  return (statSync(join(root, binary)).mode & 0o111) === 0 ? `${binary} is not executable` : null;
}

function isNotice(path: string): boolean {
  return /^(?:LICEN[CS]E|NOTICE)(?:$|[.-])/i.test(path.slice(path.lastIndexOf('/') + 1));
}

function isLicense(path: string): boolean {
  return /^LICEN[CS]E(?:$|[.-])/i.test(path.slice(path.lastIndexOf('/') + 1));
}

function missingNotice(manifest: RuntimeManifest): string | null {
  const files = new Set(Object.keys(manifest.files));
  const expected = [...files].filter((path) => isNotice(path) || README_LICENSES.has(path)).sort();
  if (JSON.stringify(manifest.notices) !== JSON.stringify(expected))
    return 'manifest.json has an incomplete license and notice inventory';

  const packages = [...files].filter((path) => path.endsWith('/package.json'));
  const packageSet = new Set(packages);
  const licenses = expected.filter((path) => isLicense(path) || README_LICENSES.has(path));
  for (const packagePath of packages) {
    let directory = packagePath.slice(0, -'/package.json'.length);
    if (directory.startsWith('node_modules/@esbuild/')) {
      if (!files.has('node_modules/esbuild/LICENSE.md'))
        return `${directory} has no esbuild license`;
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
    if (!directory.startsWith('node_modules/')) return `${ownPackage} has no staged license`;
  }
  for (const name of VICTORY_VENDOR_LICENSES) {
    const path = `node_modules/victory-vendor/lib-vendor/${name}/LICENSE`;
    if (files.has('node_modules/victory-vendor/package.json') && !files.has(path))
      return `${path} is missing`;
  }
  return null;
}

interface RuntimeManifest {
  binary: string;
  files: Record<string, unknown>;
  notices: string[];
}

function readManifest(root: string): RuntimeManifest | string {
  // Its type before its contents: reading a FIFO named manifest.json blocks for
  // as long as nobody writes to it, and the compiler would answer nothing at
  // all rather than refusing the runtime.
  const path = join(root, MANIFEST_FILE);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
    return `${MANIFEST_FILE} is not a regular file`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return `${MANIFEST_FILE} could not be read`;
  }
  if (typeof parsed !== 'object' || parsed === null) return `${MANIFEST_FILE} is not a runtime`;
  const { binary, files, notices } = parsed as Record<string, unknown>;
  if (
    typeof binary !== 'string' ||
    typeof files !== 'object' ||
    files === null ||
    !Array.isArray(notices) ||
    !notices.every((notice: unknown): notice is string => typeof notice === 'string')
  )
    return `${MANIFEST_FILE} is not a runtime`;
  return { binary, files: files as Record<string, unknown>, notices };
}

/**
 * A packaged worker is always told where its runtime is, so a manifest sitting
 * beside this module with nothing configured means the variable was lost;
 * refuse rather than resolve from ancestor and global node_modules. A checkout
 * stages its runtimes one level down, per architecture, so neither
 * `sidecar/canvas-runtime/manifest.json` nor `sidecar/dist/canvas-runtime` ever
 * exists there.
 */
function strandedRuntime(): string | null {
  const directory = moduleDirectory();
  const stranded = [
    join(directory, 'canvas-runtime', MANIFEST_FILE),
    join(directory, '..', 'canvas-runtime', MANIFEST_FILE),
  ].find((path) => statIfPresent(path) !== null);
  return stranded === undefined ? null : `${stranded} was never configured`;
}

function moduleDirectory(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function statIfPresent(path: string): { isFile(): boolean } | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}
