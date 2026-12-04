// Where the CanvasHost simulator app and its CanvasKit framework come from.
// A checkout builds them once with tools/build-canvas-host.sh into
// sidecar/canvas-host/build; a packaged app ships them under
// resources/sidecar/canvas-host and points DROIDEX_CANVAS_HOST_DIR at them.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CANVAS_HOST_BUNDLE_ID = 'ai.droidex.canvas.host';

/** The directory holding CanvasHost.app and CanvasKit.framework, or null when unbuilt. */
export function canvasHostDir(): string | null {
  if (process.env.DROIDEX_CANVAS_HOST_DIR) return process.env.DROIDEX_CANVAS_HOST_DIR;
  const here = fileURLToPath(import.meta.url);
  // src/canvas/native under tsx, dist/chunks once built: the checkout's host
  // project builds into sidecar/canvas-host/build either way.
  const sidecarRoot = here.includes('/dist/')
    ? join(here.slice(0, here.indexOf('/dist/')), '..')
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

/** True on machines that can run iOS designs at all: macOS with Xcode's simctl. */
export function nativeDesignsSupported(): boolean {
  return process.platform === 'darwin';
}
