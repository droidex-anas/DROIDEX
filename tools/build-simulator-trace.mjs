// Builds what tells which line of a SwiftUI app a view comes from: the tool that
// traces the app's source, for this Mac, and the library that listens inside the
// app, for the iOS simulator. The first build takes minutes, so what it makes is
// kept and used again until its sources change.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(root, 'native/simulator-trace');
const outdir = join(root, 'electron/dist/simulator-trace');

if (process.platform !== 'darwin' || process.arch !== 'arm64' || !hasSimulatorSdk()) {
  console.log('Skipped the simulator tracer: it needs a Mac with Apple silicon and Xcode.');
  process.exit(0);
}

const built = join(root, 'node_modules/.cache/simulator-trace', sourceHash());
if (!existsSync(built)) build(built);
rmSync(outdir, { recursive: true, force: true });
cpSync(built, outdir, { recursive: true });

function hasSimulatorSdk() {
  try {
    execFileSync('xcrun', ['--sdk', 'iphonesimulator', '--show-sdk-path'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function sourceHash() {
  const hash = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url)));
  const folders = ['Sources', 'Listener'].flatMap((folder) =>
    readdirSync(join(source, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)),
  );
  const packageFiles = ['Package.swift', 'Package.resolved'].map((name) => join(source, name));
  for (const file of [...packageFiles, ...folders].sort())
    hash.update(`\0${file.slice(source.length)}\0`).update(readFileSync(file));
  return hash.digest('hex').slice(0, 16);
}

function build(folder) {
  console.log('Building the simulator tracer. This takes some minutes, once for each change to it.');
  const unfinished = `${folder}.${process.pid}`;
  mkdirSync(unfinished, { recursive: true });

  const swift = ['swift', 'build', '--package-path', source, '--product', 'simulator-trace'];
  swift.push('--configuration', 'release', '--arch', 'arm64');
  // The prebuilt swift-syntax is a download that Package.resolved does not pin.
  swift.push('--disable-experimental-prebuilts');
  execFileSync('xcrun', swift, { stdio: 'inherit' });
  const products = execFileSync('xcrun', [...swift, '--show-bin-path'], { encoding: 'utf8' });
  const tracer = join(products.trim(), 'simulator-trace');
  execFileSync('xcrun', ['strip', '-o', join(unfinished, 'simulator-trace'), tracer]);

  const listener = join(unfinished, 'listener.dylib');
  const clang = ['--sdk', 'iphonesimulator', 'clang', '-dynamiclib', '-fobjc-arc', '-O2'];
  // An app with an Intel-only library runs as one for Intel.
  clang.push('-arch', 'arm64', '-arch', 'x86_64');
  clang.push('-mios-simulator-version-min=14.0', '-framework', 'UIKit');
  clang.push('-install_name', '@rpath/listener.dylib', '-o', listener);
  execFileSync('xcrun', [...clang, join(source, 'Listener/listener.m')], { stdio: 'inherit' });
  // Packaging signs it again, as all code in the app.
  execFileSync('codesign', ['--force', '--sign', '-', listener]);

  renameSync(unfinished, folder);
}
