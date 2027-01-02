import { homedir } from 'node:os';
import { join } from 'node:path';

// Blank and whitespace-only values are treated as unset: .env.example documents
// empty assignments, and a CLI's own home override reaches us the same way.
export function nonEmptyEnv(value: string | undefined, fallback: string): string {
  if (!value?.trim()) return fallback;
  return value;
}

export function droidexUserDataDir(platform: NodeJS.Platform = process.platform): string {
  return nonEmptyEnv(process.env.DROIDEX_USER_DATA_DIR, join(appDataDir(platform), 'DROIDEX'));
}

// Where Electron's app.getPath('appData') points, so a sidecar started on its
// own finds the profile the app uses.
function appDataDir(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support');
  if (platform === 'win32') return windowsAppData();
  return nonEmptyEnv(process.env.XDG_CONFIG_HOME, join(homedir(), '.config'));
}

export const windowsAppData = () =>
  nonEmptyEnv(process.env.APPDATA, join(homedir(), 'AppData', 'Roaming'));
export const windowsLocalAppData = () =>
  nonEmptyEnv(process.env.LOCALAPPDATA, join(homedir(), 'AppData', 'Local'));

/** Where a chat with no project folder runs: a teammate's in a folder that teammate keeps. */
export function chatFolder(teammate?: { id: string }): string {
  return join(droidexUserDataDir(), ...(teammate ? ['teammates', teammate.id] : ['chats']));
}
// Transcripts DROIDEX writes itself, for providers that keep no session file of
// their own. Beside the profile rather than under ~/.factory because the Droid
// CLI neither writes nor reads them, and a dev instance launched with its own
// DROIDEX_USER_DATA_DIR gets its own set.
export function providerSessionsDir(): string {
  return join(droidexUserDataDir(), 'provider-sessions');
}

export const copilotHome = () => nonEmptyEnv(process.env.COPILOT_HOME, join(homedir(), '.copilot'));
export const grokHome = () => nonEmptyEnv(process.env.GROK_HOME, join(homedir(), '.grok'));

// The tokens of each turn, for a harness that keeps no count DROIDEX can read.
export function turnLogDir(): string {
  return join(droidexUserDataDir(), 'turn-usage');
}

// Canvas boards, their immutable source revisions and owned assets (spec §7).
// Beside the profile so a dev instance launched with its own
// DROIDEX_USER_DATA_DIR designs against its own boards.
export function canvasDir(): string {
  return join(droidexUserDataDir(), 'canvases');
}

// Saved library copies, beside the boards rather than inside them: an item
// owns its source and images and outlives the canvas it came from (spec §7).
export function canvasLibraryDir(): string {
  return join(droidexUserDataDir(), 'canvas-library');
}

// Instance-private state that cannot be shared between two running instances:
// the history index enforces a single-writer lease, so a dev instance launched
// with DROIDEX_USER_DATA_DIR needs its own copy beside its profile instead of
// fighting the main app over ~/.factory/droidex. The Electron main process sets
// DROIDEX_HISTORY_DIR only when the profile dir was explicitly overridden; every
// other launcher (production default, bare sidecar runs) keeps ~/.factory/droidex.
// Blank and whitespace-only values are treated as unset because .env.example
// documents empty assignments. Resolved per call because tests steer HOME at runtime.
export function droidexHistoryDir(): string {
  return nonEmptyEnv(process.env.DROIDEX_HISTORY_DIR, join(homedir(), '.factory', 'droidex'));
}

// Images saved by Droid's built-in GenerateImage tool (~/.factory/generated-images).
// Resolved per call because tests steer HOME at runtime.
export function factoryGeneratedImagesDir(): string {
  return join(homedir(), '.factory', 'generated-images');
}
