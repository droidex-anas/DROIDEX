import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import {
  HARNESSES,
  type EnvironmentReport,
  type InstallChannel,
  type PackageManagers,
  type HarnessDefinition,
} from '@droidex/protocol';
import { childEnv } from './childEnv.js';

const DEFAULT_WINDOWS_EXECUTABLE_EXTENSIONS = '.COM;.EXE;.BAT;.CMD';

function execFileAsync(
  command: string,
  args: readonly string[],
  options: { timeout: number; env?: NodeJS.ProcessEnv },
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
    requireFile?: boolean;
  } = {},
): string | undefined {
  const check = options.requireFile ? isRunnableFile : isExecutable;
  const override = process.env[envVar];
  if (override && check(override)) return override;
  const standard = [
    ...(options.before ?? []),
    join(homedir(), '.local', 'bin', command),
    ...(options.afterLocalBin ?? []),
    `/opt/homebrew/bin/${command}`,
    `/usr/local/bin/${command}`,
  ];
  const findPath = () => {
    const onPath = resolveOnPathSync(command);
    return onPath && check(onPath) ? onPath : undefined;
  };
  if (options.pathFirst) return findPath() ?? standard.find(check) ?? options.after?.find(check);
  return standard.find(check) ?? findPath() ?? options.after?.find(check);
}

/** Where a harness's CLI is, for one its definition describes in full. */
export function resolveHarnessCli({
  command,
  pathEnv,
  homeBins,
}: HarnessDefinition['cli']): string | undefined {
  return resolveCliExecutable(command, pathEnv, {
    pathFirst: true,
    requireFile: true,
    afterLocalBin: homeBins.map((folder) => join(homedir(), folder, command)),
  });
}

// Synchronous, runtime-facing resolver. Returns the literal `droid` (resolved
// via PATH at spawn time) when no known location holds an executable.
export function resolveDroidPath(): string {
  // Read here, not at the top level, so the history worker's bundle drops the definitions.
  const { command, pathEnv, homeBins } = HARNESSES.droid.cli;
  return (
    resolveCliExecutable(command, pathEnv, {
      before: homeBins.map((folder) => join(homedir(), folder, command)),
    }) ?? command
  );
}

// Builds the spawn target for `spawnDroidDaemon`, which spawns without a shell.
// On Windows the npm-installed `droid` is a `.cmd` shim that can't be spawned
// directly, so route it through cmd.exe.
export function wrapDroidInvocation(
  droidPath: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): { execPath: string; execArgs: string[] } {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(droidPath)) {
    const commandShell = process.env.ComSpec;
    return {
      execPath: commandShell?.trim() ? commandShell : 'cmd.exe',
      execArgs: ['/c', droidPath, ...args],
    };
  }
  return { execPath: droidPath, execArgs: args };
}

export function buildDroidInvocation(args: string[]): { execPath: string; execArgs: string[] } {
  return wrapDroidInvocation(resolveDroidPath(), args);
}

export function resolveOnPathSync(command: string): string | undefined {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  if (process.platform === 'win32') {
    const exts = windowsExecutableExtensions(process.env.PATHEXT);
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = join(dir, command + ext);
        if (existsSync(candidate)) return candidate;
      }
    }
    return undefined;
  }
  for (const dir of dirs) {
    const candidate = join(dir, command);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

export function windowsExecutableExtensions(pathExt: string | undefined): string[] {
  return (pathExt?.trim() ? pathExt : DEFAULT_WINDOWS_EXECUTABLE_EXTENSIONS)
    .split(';')
    .map((extension) => extension.trim())
    .filter(Boolean);
}

const AUTH_MARKER_NAMES = ['auth.v2.key', 'auth.v2.loginkeychain'];

export function hasCliLogin(authDir = join(homedir(), '.factory')): boolean {
  return AUTH_MARKER_NAMES.some((name) => existsSync(join(authDir, name)));
}

export async function detectEnvironment(apiKeyConfigured: boolean): Promise<EnvironmentReport> {
  const cliPath = await resolveCliPath();
  // Route a Windows .cmd/.bat shim through cmd.exe; execFile can't run it directly.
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

export function availableChannels(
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

async function resolveCliPath(): Promise<string | undefined> {
  if (process.env.DROID_PATH && isExecutable(process.env.DROID_PATH)) return process.env.DROID_PATH;
  // Shared resolution order so what onboarding reports as "installed" is exactly
  // what DroidRuntime will spawn for login/update/session commands.
  const cliCandidates = [
    join(homedir(), '.factory', 'bin', 'droid'),
    join(homedir(), '.local', 'bin', 'droid'),
    '/opt/homebrew/bin/droid',
    '/usr/local/bin/droid',
  ];
  for (const candidate of cliCandidates) {
    if (isExecutable(candidate)) return candidate;
  }
  // A PATH hit is runnable by the runtime's `droid` fallback, so it stays
  // consistent with resolveDroidPath().
  const onPath = await commandPath('droid');
  return onPath && isExecutable(onPath) ? onPath : undefined;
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

function probeCliVersion(cliPath: string): Promise<string | undefined> {
  const { execPath, execArgs } = wrapDroidInvocation(cliPath, ['--version']);
  return commandVersion(execPath, execArgs);
}

async function commandVersion(command: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(command, args, { timeout: 8000, env: childEnv() });
    const match = /\d+\.\d+\.\d+/.exec(stdout);
    return match ? match[0] : stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}
