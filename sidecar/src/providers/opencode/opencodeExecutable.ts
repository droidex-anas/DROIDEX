import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { HARNESSES } from '@droidex/protocol';
import {
  isRunnableFile as isBaseRunnableFile,
  windowsExecutableExtensions,
} from '../../Environment.js';
import { windowsCmdInvocation } from '../../windowsCmd.js';

// Candidates stay in spawn order even when they are missing or unusable, so a
// caller that fails to launch one can fall back to the next.
export function openCodeExecutableCandidates(): string[] {
  const candidates = [
    process.env[HARNESSES.opencode.cli.pathEnv],
    ...pathCandidates(),
    ...userBinCandidates(),
    '/opt/homebrew/bin/opencode',
    '/usr/local/bin/opencode',
    join(homedir(), '.local', 'bin', 'opencode'),
  ].filter((path): path is string => Boolean(path));
  return [...new Set(candidates)];
}

export function resolveOpenCodePath(): string | undefined {
  return openCodeExecutableCandidates().find(isRunnableFile);
}

export function parseOpenCodeVersion(raw: string): string | undefined {
  const text = raw.trim();
  const bare = /^(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/.exec(text);
  if (bare) return bare[1];
  return /^opencode\s+v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)/i.exec(text)?.[1];
}

// Windows npm installs expose opencode as a .cmd shim, which Node cannot spawn
// directly. Invoke the shim through cmd.exe without enabling shell mode.
export function wrapOpenCodeInvocation(
  executable: string,
  args: string[],
): { execPath: string; execArgs: string[]; windowsVerbatimArguments?: boolean } {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const invocation = windowsCmdInvocation(executable, args);
    return {
      execPath: invocation.command,
      execArgs: invocation.args,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    };
  }
  return { execPath: executable, execArgs: args };
}

function userBinCandidates(): string[] {
  const names = process.platform === 'win32' ? ['opencode.exe', 'opencode'] : ['opencode'];
  return HARNESSES.opencode.cli.homeBins.flatMap((folder) =>
    names.map((name) => join(homedir(), folder, name)),
  );
}

function pathCandidates(): string[] {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  if (process.platform !== 'win32') return dirs.map((dir) => join(dir, 'opencode'));
  return dirs.flatMap((dir) =>
    windowsExecutableExtensions(process.env.PATHEXT).map((extension) =>
      join(dir, `opencode${extension}`),
    ),
  );
}

function isRunnableFile(path: string): boolean {
  if (!isBaseRunnableFile(path)) return false;
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat ? !hasMissingExecTarget(path, stat.size) : false;
}

// The script installer's launcher is a tiny shell script that execs an absolute
// binary. Its own executable bit survives an upgrade that removed that binary.
function hasMissingExecTarget(path: string, size: number): boolean {
  if (size > 8192) return false;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return false;
  }
  if (!text.startsWith('#!')) return false;
  const execLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('exec '))
    .at(-1);
  if (!execLine) return false;
  return absoluteShellWords(execLine).some((target) => !existsSync(target));
}

function absoluteShellWords(line: string): string[] {
  return [
    ...line.matchAll(/(?:^|\s)(?:'(?<single>\/[^']+)'|"(?<double>\/[^"]+)"|(?<bare>\/[^\s'"]+))/g),
  ].flatMap((match) => {
    const target = match.groups?.single ?? match.groups?.double ?? match.groups?.bare;
    return target ? [target] : [];
  });
}
