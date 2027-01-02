import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { delimiter, extname, join } from 'node:path';
import { promisify } from 'node:util';
import {
  HARNESSES,
  type EnvironmentReport,
  type InstallChannel,
  type PackageManagers,
  type HarnessDefinition,
} from '@droidex/protocol';
import { childEnv } from './childEnv.js';
import { windowsAppData, windowsLocalAppData } from './droidexPaths.js';
import { windowsCmdInvocation } from './windowsCmd.js';

const DEFAULT_WINDOWS_EXECUTABLE_EXTENSIONS = '.COM;.EXE;.BAT;.CMD';

function execFileAsync(
  command: string,
  args: readonly string[],
  options: { timeout: number; env?: NodeJS.ProcessEnv; windowsVerbatimArguments?: boolean },
) {
  return promisify(execFile)(command, args, options);
}

export function isRunnableFile(path: string): boolean {
  return isExecutable(path) && statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

export function resolveCliExecutable(
  command: string,
  envVar: string,
  options: {
    before?: readonly string[];
    afterLocalBin?: readonly string[];
    after?: readonly string[];
    pathFirst?: boolean;
    canRun?: (path: string) => boolean;
  } = {},
): string | undefined {
  const check = options.canRun ?? isExecutable;
  const override = process.env[envVar];
  if (override && check(override)) return override;
  const standard = [
    ...(options.before ?? []),
    join(homedir(), '.local', 'bin', command),
    ...(options.afterLocalBin ?? []),
    ...sharedBinFolders().map((folder) => join(folder, command)),
  ].flatMap(executableCandidates);
  const findPath = () => resolveOnPathSync(command, check);
  if (options.pathFirst) return findPath() ?? standard.find(check) ?? options.after?.find(check);
  return standard.find(check) ?? findPath() ?? options.after?.find(check);
}

/** Where package managers put commands, for an app that did not inherit the shell's PATH. */
export function sharedBinFolders(): string[] {
  if (process.platform !== 'win32') return ['/opt/homebrew/bin', '/usr/local/bin'];
  return [
    join(windowsAppData(), 'npm'),
    join(windowsLocalAppData(), 'Microsoft', 'WinGet', 'Links'),
  ];
}

/** The files a command's path can name: on Windows, one for each PATHEXT extension. */
export function executableCandidates(path: string): string[] {
  if (process.platform !== 'win32') return [path];
  const extensions = windowsExecutableExtensions(process.env.PATHEXT);
  const own = extname(path).toLowerCase();
  if (extensions.some((extension) => extension.toLowerCase() === own)) return [path];
  return extensions.map((extension) => path + extension);
}

/** Where a harness's CLI is, for one its definition describes in full. */
export function resolveHarnessCli({
  command,
  pathEnv,
  homeBins,
}: HarnessDefinition['cli']): string | undefined {
  return resolveCliExecutable(command, pathEnv, {
    pathFirst: true,
    canRun: isRunnableFile,
    afterLocalBin: homeBins.map((folder) => join(homedir(), folder, command)),
  });
}

// Synchronous, runtime-facing resolver. Returns the literal `droid` (resolved
// via PATH at spawn time) when no known location holds an executable.
export function resolveDroidPath(): string {
  return installedDroidPath() ?? HARNESSES.droid.cli.command;
}

function installedDroidPath(): string | undefined {
  // Read here, not at the top level, so the history worker's bundle drops the definitions.
  const { command, pathEnv, homeBins } = HARNESSES.droid.cli;
  return resolveCliExecutable(command, pathEnv, {
    before: homeBins.map((folder) => join(homedir(), folder, command)),
  });
}

interface DroidInvocation {
  execPath: string;
  execArgs: string[];
  windowsVerbatimArguments?: boolean;
}

// Builds the spawn target for Droid, which is spawned without a shell. On
// Windows the npm-installed `droid` is a `.cmd` shim that can't be spawned
// directly, so route it through cmd.exe.
export function wrapDroidInvocation(
  droidPath: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): DroidInvocation {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(droidPath)) {
    const { command, args: execArgs, ...options } = windowsCmdInvocation(droidPath, args);
    return { execPath: command, execArgs, ...options };
  }
  return { execPath: droidPath, execArgs: args };
}

export function buildDroidInvocation(args: string[]): DroidInvocation {
  return wrapDroidInvocation(resolveDroidPath(), args);
}

export function resolveOnPathSync(
  command: string,
  canRun: (path: string) => boolean = isExecutable,
): string | undefined {
  return (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .flatMap((dir) => executableCandidates(join(dir, command)))
    .find((candidate) => canRun(candidate));
}

function windowsExecutableExtensions(pathExt: string | undefined): string[] {
  return (pathExt?.trim() ? pathExt : DEFAULT_WINDOWS_EXECUTABLE_EXTENSIONS)
    .split(';')
    .map((extension) => extension.trim())
    .filter(Boolean);
}

export const AUTH_MARKER_NAMES = ['auth.v2.key', 'auth.v2.loginkeychain', 'auth.v2.keyring'];

export function hasCliLogin(authDir = join(homedir(), '.factory')): boolean {
  return AUTH_MARKER_NAMES.some((name) => existsSync(join(authDir, name)));
}

export async function detectEnvironment(apiKeyConfigured: boolean): Promise<EnvironmentReport> {
  // The same lookup as the runtime's, so what onboarding reports as installed
  // is exactly what DroidRuntime will spawn.
  const cliPath = installedDroidPath();
  const cliVersion = cliPath ? await probeCliVersion(cliPath) : undefined;
  const packageManagers = await detectPackageManagers();

  return {
    platform: process.platform,
    arch: process.arch,
    osVersion: release(),
    node: { present: true, version: process.version.replace(/^v/, '') },
    cli: {
      present: Boolean(cliPath),
      path: cliPath ?? 'droid',
      version: cliVersion,
    },
    packageManagers,
    auth: {
      apiKeyConfigured,
      loginPresent: hasCliLogin(),
    },
    availableChannels: availableChannels(packageManagers),
  };
}

function availableChannels(
  pm: PackageManagers,
  platform: NodeJS.Platform = process.platform,
): InstallChannel[] {
  const channels: InstallChannel[] = [];
  // The official installer is a POSIX shell script, so only offer it where a
  // `sh` pipeline can run. On Windows curl exists but `sh` usually does not.
  if (pm.curl && platform !== 'win32') channels.push('script');
  // The brew installer uses `--cask`, which only exists on macOS Homebrew;
  // Linuxbrew would fail deterministically.
  if (pm.brew && platform === 'darwin') channels.push('brew');
  if (pm.npm) channels.push('npm');
  return channels;
}

// A path that exists but is not executable (broken/partial install) must not
// be reported as a present CLI. On Windows X_OK is not meaningful, so fall
// back to plain existence there.
export function isExecutable(path: string): boolean {
  if (!existsSync(path)) return false;
  if (process.platform === 'win32') return true;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function detectPackageManagers(): Promise<PackageManagers> {
  const [brew, npm, curl, pnpm] = await Promise.all([
    commandExists('brew'),
    commandExists('npm'),
    commandExists('curl'),
    commandExists('pnpm'),
  ]);
  return { brew, npm, curl, pnpm };
}

async function commandExists(command: string): Promise<boolean> {
  return (await commandPath(command)) !== null;
}

async function commandPath(command: string): Promise<string | null> {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileAsync(probe, [command], { timeout: 4000, env: childEnv() });
    const first = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return first ?? null;
  } catch {
    return null;
  }
}

async function probeCliVersion(cliPath: string): Promise<string | undefined> {
  const { execPath, execArgs, ...options } = wrapDroidInvocation(cliPath, ['--version']);
  try {
    const { stdout } = await execFileAsync(execPath, execArgs, {
      ...options,
      timeout: 8000,
      env: childEnv(),
    });
    const match = /\d+\.\d+\.\d+/.exec(stdout);
    return match ? match[0] : stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}
