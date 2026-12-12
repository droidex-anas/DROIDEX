import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { childEnv } from '../../childEnv.js';
import { isExecutable, resolveOnPathSync, windowsExecutableExtensions } from '../../Environment.js';
import {
  wrapJavaScriptLauncher,
  type JavaScriptInvocation,
} from '../../processes/javaScriptLauncher.js';
import { windowsCmdInvocation } from '../../windowsCmd.js';
import type { AcpHarness } from './acpAgents.js';

// Candidates stay in spawn order even when they are missing or unusable, so a
// caller that fails to launch one can fall back to the next.
export function acpExecutableCandidates(agent: AcpHarness): string[] {
  const name = agent.executableName;
  const candidates = [
    process.env[agent.executableEnv],
    ...pathCandidates(name),
    ...userBinCandidates(agent, name),
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    join(homedir(), '.local', 'bin', name),
  ].filter((path): path is string => Boolean(path));
  return [...new Set(candidates)];
}

export function resolveAcpCompanion(executable: string, companion: string): string | undefined {
  const directory = dirname(executable);
  const ambientPath = process.env.PATH ?? '';
  const path = directory === '.' ? ambientPath : `${directory}${delimiter}${ambientPath}`;
  return resolveOnPathSync(companion, path);
}

export function resolveAcpPath(agent: AcpHarness): string | undefined {
  return acpExecutableCandidates(agent).find((path) => isRunnableAcpExecutable(agent, path));
}

export function isRunnableAcpExecutable(agent: AcpHarness, path: string): boolean {
  return (
    isRunnableFile(path) && !hasIncompatibleTarget(agent, path) && hasInstallMarker(agent, path)
  );
}

export function parseAcpVersion(raw: string): string | undefined {
  return /(?:^|[^\d.])v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)/.exec(raw.trim())?.[1];
}

// Windows npm installs expose CLIs as .cmd shims, which Node cannot spawn
// directly. Invoke the shim through cmd.exe without enabling shell mode.
export function wrapAcpInvocation(
  executable: string,
  args: string[],
  baseEnv: Record<string, string> = childEnv(),
): JavaScriptInvocation {
  const env = withExecutableDirectory(executable, baseEnv);
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const invocation = windowsCmdInvocation(executable, args);
    return {
      execPath: invocation.command,
      execArgs: invocation.args,
      env,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    };
  }
  return wrapJavaScriptLauncher(executable, args, env);
}

// Adapter shims often launch a sibling CLI (`pi-acp` launches `pi`). Their bin
// directory belongs on PATH even when the desktop app started without it.
function withExecutableDirectory(
  executable: string,
  env: Record<string, string>,
): Record<string, string> {
  const directory = dirname(executable);
  if (directory === '.') return env;
  const pathKey =
    process.platform === 'win32'
      ? (Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH')
      : 'PATH';
  const path = env[pathKey] || '';
  const sameDirectory = (entry: string) =>
    process.platform === 'win32'
      ? entry.toLowerCase() === directory.toLowerCase()
      : entry === directory;
  if (path.split(delimiter).some(sameDirectory)) return env;
  return { ...env, [pathKey]: path ? `${directory}${delimiter}${path}` : directory };
}

function userBinCandidates(agent: AcpHarness, executable: string): string[] {
  const relatives =
    process.platform === 'win32'
      ? [agent.userBinDirectory, agent.windowsBinDirectory]
      : [agent.userBinDirectory];
  return relatives.flatMap((relative) => {
    if (!relative) return [];
    const directory = join(homedir(), ...relative.split('/'));
    if (process.platform !== 'win32') return [join(directory, executable)];
    return windowsExecutableExtensions(process.env.PATHEXT).map((extension) =>
      join(directory, `${executable}${extension}`),
    );
  });
}

function pathCandidates(executable: string): string[] {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  if (process.platform !== 'win32') return dirs.map((dir) => join(dir, executable));
  return dirs.flatMap((dir) =>
    windowsExecutableExtensions(process.env.PATHEXT).map((extension) =>
      join(dir, `${executable}${extension}`),
    ),
  );
}

function isRunnableFile(path: string): boolean {
  if (!isExecutable(path)) return false;
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) return false;
  return !hasMissingExecTarget(path, stat.size);
}

function hasIncompatibleTarget(agent: AcpHarness, path: string): boolean {
  const marker = agent.incompatibleTargetExecutable;
  return marker !== undefined && targetMatchesMarker(resolvedExecutableTarget(path), marker);
}

function hasInstallMarker(agent: AcpHarness, path: string): boolean {
  const marker = agent.installMarkerExecutable;
  if (!marker) return true;
  const resolved = resolvedExecutableTarget(path);
  if (targetMatchesMarker(resolved, marker)) return true;
  const extensions =
    process.platform === 'win32' ? windowsExecutableExtensions(process.env.PATHEXT) : [''];
  return extensions.some((extension) =>
    isExecutable(join(dirname(resolved), `${marker}${extension}`)),
  );
}

function targetMatchesMarker(resolved: string, marker: string): boolean {
  const target = basename(resolved).toLowerCase();
  return target === marker || target.startsWith(`${marker}-`) || target.startsWith(`${marker}.`);
}

function resolvedExecutableTarget(path: string): string {
  let resolved = path;
  try {
    resolved = realpathSync(path);
  } catch {
    // The executable bit already proved the path exists; a vanishing symlink is
    // handled when spawn fails and the next candidate is tried.
  }
  const stat = statSync(resolved, { throwIfNoEntry: false });
  const launchTarget = stat?.isFile() ? staticExecTarget(resolved, stat.size) : undefined;
  if (!launchTarget) return resolved;
  try {
    return realpathSync(launchTarget);
  } catch {
    // isRunnableFile already rejected a missing launcher target.
    return resolved;
  }
}

// Some script installers use a tiny shell launcher that execs an absolute
// binary. Its own executable bit survives an upgrade that removed that binary.
function hasMissingExecTarget(path: string, size: number): boolean {
  const target = staticExecTarget(path, size);
  return target !== undefined && !existsSync(target);
}

function staticExecTarget(path: string, size: number): string | undefined {
  if (size > 8192) return undefined;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  if (!text.startsWith('#!')) return undefined;
  const execLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('exec '))
    .at(-1);
  return execLine ? execTarget(execLine) : undefined;
}

function execTarget(line: string): string | undefined {
  const rest = line
    .trim()
    .slice('exec '.length)
    .trimStart()
    .replace(/^--\s+/, '');
  let target = '';
  let quote: string | undefined;
  for (const char of rest) {
    if (quote) {
      if (char === quote) quote = undefined;
      else target += char;
      continue;
    }
    if (/\s/.test(char) || '<>|&;'.includes(char)) break;
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    target += char;
  }
  if (quote || !target.startsWith('/') || /[$`\\*?[\]{}]/.test(target)) return undefined;
  return target;
}
