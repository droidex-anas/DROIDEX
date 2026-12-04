// Where the CanvasHost simulator app and its CanvasKit framework come from.
// A checkout builds them once with tools/build-canvas-host.sh into
// sidecar/canvas-host/build; a packaged app ships them under
// resources/sidecar/canvas-host and points DROIDEX_CANVAS_HOST_DIR at them.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CANVAS_HOST_BUNDLE_ID = 'ai.droidex.canvas.host';

/** The directory holding CanvasHost.app and CanvasKit.framework, or null when unbuilt. */
function canvasHostDir(): string | null {
  if (process.env.DROIDEX_CANVAS_HOST_DIR) return process.env.DROIDEX_CANVAS_HOST_DIR;
  const here = fileURLToPath(import.meta.url);
  // src/canvas/native under tsx, dist/chunks once built: the checkout's host
  // project builds into sidecar/canvas-host/build either way.
  const sidecarRoot = here.includes('/dist/')
    ? here.slice(0, here.indexOf('/dist/'))
    : join(here, '..', '..', '..', '..');
  const devBuild = join(
    sidecarRoot,
    'canvas-host',
    'build',
    'dd',
    'Build',
    'Products',
    'Debug-iphonesimulator',
  );
  return existsSync(join(devBuild, 'CanvasHost.app')) ? devBuild : null;
}

/** CanvasHost.app for simctl install, or null when the host has not been built. */
export function canvasHostAppPath(): string | null {
  const dir = canvasHostDir();
  if (!dir) return null;
  const app = join(dir, 'CanvasHost.app');
  return existsSync(app) ? app : null;
}

/** The framework directory dylib compiles link CanvasKit from (-F). */
export function canvasKitFrameworksDir(): string | null {
  const dir = canvasHostDir();
  if (!dir) return null;
  return existsSync(join(dir, 'CanvasKit.framework')) ? dir : null;
}

/** The compiled canvas-capture helper binary, or null when unbuilt. */
export function canvasCaptureBinaryPath(): string | null {
  const here = fileURLToPath(import.meta.url);
  const sidecarRoot = here.includes('/dist/')
    ? here.slice(0, here.indexOf('/dist/'))
    : join(here, '..', '..', '..', '..');
  const binary = join(sidecarRoot, 'canvas-capture', 'build', 'canvas-capture');
  return existsSync(binary) ? binary : null;
}

/** True on machines that can run iOS designs at all: macOS with Xcode's simctl. */
export function nativeDesignsSupported(): boolean {
  return process.platform === 'darwin';
}

/**
 * The host app, building it first when a checkout has not. Building is one
 * xcodebuild of our own project — no design code involved — so it needs no
 * approval; the alternative is every user's first iOS frame failing with a
 * manual step. Single-flight: concurrent presenters join the same build.
 */
let building: Promise<string | null> | null = null;

export function ensureCanvasHostBuilt(): Promise<string | null> {
  const existing = canvasHostAppPath();
  if (existing) return Promise.resolve(existing);
  building ??= buildCanvasHost().finally(() => {
    building = null;
  });
  return building;
}

async function buildCanvasHost(): Promise<string | null> {
  if (process.env.DROIDEX_CANVAS_HOST_DIR) return null; // packaged or overridden: never builds
  const here = fileURLToPath(import.meta.url);
  const sidecarRoot = here.includes('/dist/')
    ? here.slice(0, here.indexOf('/dist/'))
    : join(here, '..', '..', '..', '..');
  const script = join(sidecarRoot, '..', 'tools', 'build-canvas-host.sh');
  if (!existsSync(script)) return null;
  try {
    await new Promise<void>((resolve, reject) => {
      execFile('bash', [script], { timeout: 10 * 60 * 1000 }, (error) => {
        if (error) reject(new Error(`The canvas host build failed: ${error.message}`));
        else resolve();
      });
    });
  } catch {
    return null;
  }
  return canvasHostAppPath();
}
