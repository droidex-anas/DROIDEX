import {
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithoutStdio,
} from 'node:child_process';
import { childEnv } from './childEnv.js';
import { windowsCmdInvocation } from './windowsCmd.js';
import {
  HARNESSES,
  harnessDefinition,
  type InstallChannel,
  type ProviderKind,
} from '@droidex/protocol';

type StreamingSpawn = (
  command: string,
  args: readonly string[],
  options: Omit<SpawnOptionsWithoutStdio, 'stdio'>,
) => ChildProcessWithoutNullStreams;

export interface ShellCommand {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  windowsVerbatimArguments?: boolean;
}

/** One of a harness's documented installers, ready to run. */
export function buildInstallCommand(provider: ProviderKind, channel: InstallChannel): ShellCommand {
  const { installers } = harnessDefinition(provider).cli;
  const installer = installers.find((entry) => entry.channel === channel);
  if (!installer) throw new Error(`${provider} has no ${channel} installer.`);
  if (installer.channel === 'script') {
    // Download to a temp file first so a failed curl aborts before the shell
    // runs; a piped `curl | sh` would swallow download errors and could
    // report a successful install with nothing installed.
    const script = `f="$(mktemp)" && curl -fsSL ${installer.url} -o "$f" && ${installer.shell} "$f"; r=$?; rm -f "$f"; exit $r`;
    return { command: 'sh', args: ['-c', script] };
  }
  const [command, ...args] = installer.command.split(' ');
  return { command, args };
}

// `droid update` self-detects the install method. When the CLI is missing we
// fall back to the channel installer.
export function buildUpdateCommand(
  channel: InstallChannel | undefined,
  droidPath: string,
  cliPresent: boolean,
): ShellCommand {
  if (cliPresent) return { command: droidPath, args: [...HARNESSES.droid.cli.updateArgs] };
  return buildInstallCommand('droid', channel ?? 'script');
}

export interface ProgressLine {
  stream: 'stdout' | 'stderr';
  line: string;
}

export function completedProcessExitCode(code: number | null): number {
  return code ?? 1;
}

export function streamingInvocation(
  cmd: ShellCommand,
  platform: NodeJS.Platform = process.platform,
  commandShell = process.env.ComSpec,
): ShellCommand {
  if (platform !== 'win32' || (cmd.command !== 'npm' && !/\.(?:cmd|bat)$/i.test(cmd.command))) {
    return cmd;
  }
  return {
    ...windowsCmdInvocation(cmd.command, cmd.args, commandShell),
    ...(cmd.env ? { env: cmd.env } : {}),
  };
}

export function runStreaming(
  cmd: ShellCommand,
  onLine: (line: ProgressLine) => void,
  spawnProcess: StreamingSpawn = spawn,
): Promise<number> {
  return new Promise((resolve) => {
    // Windows npm and Droid `.cmd` shims require cmd.exe. Invoke that executable
    // explicitly; never enable Node's generic shell mode.
    const invocation = streamingInvocation(cmd);
    // An installer runs npm and package lifecycle scripts, so it gets the same
    // scrubbed environment a harness does rather than the app's own.
    const child = spawnProcess(invocation.command, invocation.args, {
      shell: false,
      env: childEnv(invocation.env ?? process.env),
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });

    const pump = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.length) onLine({ stream, line });
      }
    };

    child.stdout.on('data', pump('stdout'));
    child.stderr.on('data', pump('stderr'));
    child.on('error', (err) => {
      onLine({ stream: 'stderr', line: err instanceof Error ? err.message : String(err) });
      resolve(1);
    });
    child.on('close', (code) => {
      resolve(completedProcessExitCode(code));
    });
  });
}
