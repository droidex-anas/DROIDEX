import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

import { HARNESSES } from '@droidex/protocol';

import { isRunnableFile, resolveCliExecutable } from '../../Environment.js';

// Absolute path to the Claude Code CLI, or undefined when nothing is installed.
export function resolveClaudePath(): string | undefined {
  const { command, pathEnv, homeBins } = HARNESSES.claude.cli;
  const path =
    resolveCliExecutable(command, pathEnv, {
      afterLocalBin: homeBins.map((folder) => join(homedir(), folder, command)),
      canRun: isRunnableFile,
    }) ?? newestNativeVersion();
  return path && behindNpmShim(path);
}

// The agent SDK spawns this path without a shell, which a Windows npm `.cmd`
// shim needs. The package installed beside the shim holds the program it runs.
function behindNpmShim(path: string): string {
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(path)) return path;
  const packageBin = join(dirname(path), 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
  const program = join(packageBin, 'claude.exe');
  return isRunnableFile(program) ? program : path;
}

// The native installer keeps each version it downloads here and links
// ~/.local/bin/claude to one of them. A launcher that is missing or points at
// a deleted file leaves the install itself usable, and updating through it
// writes the launcher again.
function newestNativeVersion(): string | undefined {
  const xdg = process.env.XDG_DATA_HOME;
  const dataHome = xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'share');
  const versions = join(dataHome, 'claude', 'versions');
  let names: string[];
  try {
    names = readdirSync(versions);
  } catch {
    return undefined;
  }
  // The installer downloads into this folder under a temporary name first.
  return names
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    .map((name) => join(versions, name))
    .find(isRunnableFile);
}
