import { execFile, spawn } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';

import {
  completedProcessExitCode,
  runStreaming,
  streamingInvocation,
  type ShellCommand,
} from '../CliInstaller.js';
import { isExecutable } from '../Environment.js';
import { HARNESS_CLI_PROVIDER_KINDS } from '@droidex/protocol';
import type {
  ClientCommand,
  HarnessCliProvider,
  HarnessCliState,
  HarnessInstallSource,
  InstallChannel,
  ServerEvent,
} from '@droidex/protocol';
import { resolveClaudePath } from './claude/claudeExecutable.js';
import { resolveCodexPath, wrapCodexInvocation } from './codex/codexExecutable.js';
import { resolveDevinPath } from './devin/devinExecutable.js';
import { resolveAcpPath, wrapAcpInvocation } from './acp/acpExecutable.js';
import { ACP_HARNESSES, isAcpHarnessKind, type AcpHarness } from './acp/acpAgents.js';
import { childEnv } from '../childEnv.js';

const HARNESS_CLI_PROVIDERS = HARNESS_CLI_PROVIDER_KINDS;
const VERSION_TIMEOUT_MS = 10_000;

const execFileAsync = promisify(execFile);

type HarnessCliEvent = Extract<ServerEvent, { type: `harness.cli.${string}` }>;

// Each CLI's documented installers. Codex publishes no install script.
const INSTALLERS: Record<HarnessCliProvider, Partial<Record<InstallChannel, ShellCommand>>> = {
  claude: {
    // Downloaded to a file first so a failed curl stops before bash runs.
    script: {
      command: 'sh',
      args: [
        '-c',
        'f="$(mktemp)" && curl -fsSL https://claude.ai/install.sh -o "$f" && bash "$f"; r=$?; rm -f "$f"; exit $r',
      ],
    },
    brew: { command: 'brew', args: ['install', '--cask', 'claude-code'] },
    npm: { command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code'] },
  },
  codex: {
    brew: { command: 'brew', args: ['install', '--cask', 'codex'] },
    npm: { command: 'npm', args: ['install', '-g', '@openai/codex'] },
  },
  devin: {
    script: {
      command: 'sh',
      args: [
        '-c',
        'f="$(mktemp)" && curl -fsSL https://cli.devin.ai/install.sh -o "$f" && bash "$f"; r=$?; rm -f "$f"; exit $r',
      ],
    },
    brew: { command: 'brew', args: ['install', '--cask', 'devin-cli'] },
  },
  opencode: {
    script: {
      command: 'sh',
      args: [
        '-c',
        'f="$(mktemp)" && curl -fsSL https://opencode.ai/v2/install -o "$f" && bash "$f"; r=$?; rm -f "$f"; exit $r',
      ],
    },
    brew: { command: 'brew', args: ['install', 'anomalyco/tap/opencode-v2'] },
    npm: { command: 'npm', args: ['install', '-g', '@opencode/cli'] },
  },
  grok: {
    script: {
      command: 'sh',
      args: [
        '-c',
        'f="$(mktemp)" && curl -fsSL https://x.ai/cli/unified/install.sh -o "$f" && bash "$f"; r=$?; rm -f "$f"; exit $r',
      ],
    },
    brew: { command: 'brew', args: ['install', '--cask', 'grok-build'] },
    powershell: {
      command: 'powershell',
      args: ['-NoProfile', '-Command', 'irm https://x.ai/cli/unified/install.ps1 | iex'],
    },
  },
  gemini: {
    brew: { command: 'brew', args: ['install', 'gemini-cli'] },
    npm: { command: 'npm', args: ['install', '-g', '@google/gemini-cli'] },
  },
  cursor: {
    script: {
      command: 'sh',
      args: [
        '-c',
        'f="$(mktemp)" && curl -fsSL https://cursor.com/install -o "$f" && bash "$f"; r=$?; rm -f "$f"; exit $r',
      ],
    },
    brew: { command: 'brew', args: ['install', '--cask', 'cursor-cli'] },
    powershell: {
      command: 'powershell',
      args: ['-NoProfile', '-Command', 'irm https://cursor.com/install?win32=true | iex'],
    },
  },
  pi: {
    npm: { command: 'npm', args: ['install', '-g', '@earendil-works/pi-coding-agent', 'pi-acp'] },
  },
  amp: {
    npm: { command: 'npm', args: ['install', '-g', '@ampcode/cli', 'amp-acp'] },
  },
  antigravity: {
    script: {
      command: 'sh',
      args: [
        '-c',
        'f="$(mktemp)" && curl -fsSL https://antigravity.google/cli/install.sh -o "$f" && bash "$f"; r=$?; rm -f "$f"; exit $r',
      ],
    },
    brew: { command: 'brew', args: ['install', '--cask', 'antigravity-cli'] },
    powershell: {
      command: 'powershell',
      args: ['-NoProfile', '-Command', 'irm https://antigravity.google/cli/install.ps1 | iex'],
    },
  },
  copilot: {
    script: {
      command: 'sh',
      args: [
        '-c',
        'f="$(mktemp)" && curl -fsSL https://gh.io/copilot-install -o "$f" && bash "$f"; r=$?; rm -f "$f"; exit $r',
      ],
    },
    brew: { command: 'brew', args: ['install', '--cask', 'copilot-cli'] },
    npm: { command: 'npm', args: ['install', '-g', '@github/copilot'] },
  },
};

export function buildHarnessInstallCommand(
  provider: HarnessCliProvider,
  channel: InstallChannel,
): ShellCommand {
  if (!HARNESS_CLI_PROVIDERS.includes(provider)) {
    throw new Error(`No installable CLI for provider: ${provider}`);
  }
  const command = INSTALLERS[provider][channel];
  if (!command) throw new Error(`${provider} has no ${channel} installer.`);
  return command;
}

interface InstalledCli {
  path: string;
  source: HarnessInstallSource;
  // Null when the app that ships the CLI updates it, not DROIDEX.
  update: ShellCommand | null;
}

function isGrokManagedPath(path: string): boolean {
  const normalized = path.replaceAll('\\', '/').toLowerCase();
  return normalized.includes('/.grok/');
}

function npmUpdatePackages(
  provider: HarnessCliProvider | undefined,
  packageName: string,
): string[] {
  if (provider === 'pi') return ['@earendil-works/pi-coding-agent@latest', 'pi-acp@latest'];
  if (provider === 'amp') return ['@ampcode/cli@latest', 'amp-acp@latest'];
  return [`${packageName}@latest`];
}

function npmInstall(
  path: string,
  bin: string,
  npmCommand: string,
  provider: HarnessCliProvider | undefined,
  packageName: string,
): InstalledCli {
  return {
    path,
    source: 'npm',
    update: {
      command: npmCommand,
      args: ['install', '--global', ...npmUpdatePackages(provider, packageName)],
      // npm is a Node script; the install's own Node must be the one found.
      env: { ...process.env, PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter) },
    },
  };
}

// The binary the provider would spawn, followed to the file it links to: that
// file's location names the installer that owns it, and so the command that
// can replace it. Each updater is invoked by the path the install itself
// implies, since a GUI-launched app does not inherit the shell's PATH.
export function locateInstall(
  path: string,
  resolvedPath: string,
  provider?: HarnessCliProvider,
): InstalledCli {
  // Grok Build's unified installer may expose its agent-host binary as
  // cursor-agent. Grok owns that install and its updater; Cursor must not run
  // a second updater against the same file.
  if (provider === 'cursor' && isGrokManagedPath(resolvedPath))
    return { path, source: 'native', update: null };
  if (resolvedPath.includes('/ChatGPT.app/Contents/'))
    return { path, source: 'chatgpt', update: null };
  const brew = /^(.*)\/(Caskroom|Cellar)\/([^/]+)\//.exec(resolvedPath);
  if (brew) {
    const [, prefix, kind, token] = brew;
    return {
      path,
      source: 'homebrew',
      update: {
        command: join(prefix, 'bin', 'brew'),
        args: ['upgrade', ...(kind === 'Caskroom' ? ['--cask'] : []), token],
      },
    };
  }
  const normalizedPath = resolvedPath.replaceAll('\\', '/');
  const posixNpm = /^(.*)\/lib\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(normalizedPath);
  if (posixNpm) {
    const [, prefix, packageName] = posixNpm;
    const bin = join(prefix, 'bin');
    const npmPath = join(bin, 'npm');
    return npmInstall(path, bin, isExecutable(npmPath) ? npmPath : 'npm', provider, packageName);
  }
  const windowsNpm = /^.*?\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(normalizedPath);
  if (windowsNpm) {
    const defaultPrefix = /^(.*\/npm)\/node_modules\/(?:@[^/]+\/)?[^/]+\//.exec(
      normalizedPath,
    )?.[1];
    const bin = defaultPrefix ?? dirname(path);
    const npmPath = join(bin, 'npm.cmd');
    // The default prefix contains only package shims until npm upgrades itself.
    // Other Windows layouts put npm.cmd beside the package shims; project-local
    // node_modules/.bin directories never do.
    if (defaultPrefix || isExecutable(npmPath))
      return npmInstall(
        path,
        bin,
        isExecutable(npmPath) ? npmPath : 'npm',
        provider,
        windowsNpm[1],
      );
  }
  // Native installs update themselves in place. OpenCode's canonical command is
  // `upgrade`; `update` is only its alias. The Pi and Amp ACP adapters are only
  // distributed through npm, and Gemini has package-manager updates but no CLI
  // update command, so those unmanaged binaries have no safe updater.
  const noNativeUpdater = provider === 'pi' || provider === 'amp' || provider === 'gemini';
  return {
    path,
    source: 'native',
    update: noNativeUpdater
      ? null
      : { command: path, args: [basename(path) === 'opencode' ? 'upgrade' : 'update'] },
  };
}

function resolveHarnessPath(provider: HarnessCliProvider): string | undefined {
  switch (provider) {
    case 'claude':
      return resolveClaudePath();
    case 'codex':
      return resolveCodexPath();
    case 'devin':
      return resolveDevinPath();
    default:
      if (isAcpHarnessKind(provider)) return resolveAcpPath(ACP_HARNESSES[provider]);
      throw new Error(`Unknown harness CLI provider: ${String(provider)}`);
  }
}

function findInstall(provider: HarnessCliProvider): InstalledCli | undefined {
  const path = resolveHarnessPath(provider);
  if (!path) return undefined;
  try {
    return locateInstall(path, resolveInstallTarget(path), provider);
  } catch {
    return undefined;
  }
}

// npm's Windows bin entries are cmd shims, not symlinks. The shim text carries
// the package target relative to its own directory, which is the path whose
// layout names npm as the install owner.
function resolveInstallTarget(path: string): string {
  const resolved = realpathSync(path);
  if (process.platform !== 'win32' || !/\.cmd$/i.test(resolved)) return resolved;
  try {
    const target = /"%(?:~dp0|dp0%)\\([^"]+?)"\s+%\*/.exec(readFileSync(resolved, 'utf8'))?.[1];
    return target ? join(dirname(resolved), target) : resolved;
  } catch {
    return resolved;
  }
}

// `claude --version` prints `2.1.280 (Claude Code)`, `codex --version`
// prints `codex-cli 0.156.1`; the version is the first dotted number either way.
async function installedVersion(
  provider: HarnessCliProvider,
  path: string,
): Promise<string | undefined> {
  const acpHarness: AcpHarness | undefined = isAcpHarnessKind(provider)
    ? ACP_HARNESSES[provider]
    : undefined;
  if (acpHarness?.versionArgs?.length === 0) return undefined;
  try {
    const executableInvocation =
      provider === 'codex'
        ? wrapCodexInvocation(path, ['--version'])
        : acpHarness
          ? wrapAcpInvocation(path, [...(acpHarness.versionArgs ?? ['--version'])])
          : { execPath: path, execArgs: ['--version'], env: childEnv() };
    const invocation = streamingInvocation({
      command: executableInvocation.execPath,
      args: executableInvocation.execArgs,
      env: executableInvocation.env,
      ...(executableInvocation.windowsVerbatimArguments !== undefined
        ? { windowsVerbatimArguments: executableInvocation.windowsVerbatimArguments }
        : {}),
    });
    const { stdout } = await execFileAsync(invocation.command, invocation.args, {
      timeout: VERSION_TIMEOUT_MS,
      env: invocation.env,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
    return /\d+\.\d+\.\d+[\w.-]*/.exec(stdout)?.[0];
  } catch (error) {
    // Such as Codex needing Node.js: installed, with no version to show.
    console.error(`${provider} --version failed:`, error instanceof Error ? error.message : error);
    return undefined;
  }
}

// A package manager replaces a CLI in steps, so an updater must finish even if
// DROIDEX quits halfway: a pipe to the sidecar would break with it and kill
// `brew` or `npm` between removing the old version and linking the new one.
// The updater writes to a file instead, in its own process group.
async function runUpdater(cmd: ShellCommand): Promise<{ exitCode: number; lastLine?: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-harness-update-'));
  const logPath = join(dir, 'output.log');
  const log = await open(logPath, 'w');
  try {
    const invocation = streamingInvocation(cmd);
    let spawnError: string | undefined;
    const exitCode = await new Promise<number>((resolve) => {
      const child = spawn(invocation.command, invocation.args, {
        shell: false,
        detached: true,
        stdio: ['ignore', log.fd, log.fd],
        env: childEnv(invocation.env ?? process.env),
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      });
      child.on('error', (error) => {
        spawnError = error.message;
        resolve(1);
      });
      child.on('exit', (code) => {
        resolve(completedProcessExitCode(code));
      });
    });
    const lines = (await readFile(logPath, 'utf8'))
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const lastLine = spawnError ?? lines.at(-1);
    return { exitCode, ...(lastLine ? { lastLine } : {}) };
  } finally {
    await log.close();
    await rm(dir, { recursive: true, force: true });
  }
}

type HarnessCliCommand = Extract<ClientCommand, { type: `harness.cli.${string}` }>;

// Detects, installs and updates harness CLIs, updating
// through whichever installer owns each binary. One install or update per
// harness runs at a time.
export class HarnessCliInstaller {
  private readonly busy = new Set<HarnessCliProvider>();
  private readonly updateErrors = new Map<HarnessCliProvider, string>();

  constructor(
    private readonly emit: (event: HarnessCliEvent) => void,
    // Runs after a successful install or update: a new binary changes the
    // provider's readiness and may offer new models.
    private readonly afterChange: () => Promise<void>,
  ) {}

  async handle(cmd: HarnessCliCommand): Promise<void> {
    switch (cmd.type) {
      case 'harness.cli.check':
        await this.report();
        return;
      case 'harness.cli.install':
        await this.install(cmd.provider, cmd.channel);
        return;
      case 'harness.cli.update':
        await this.update(cmd.provider);
        return;
    }
    cmd satisfies never;
  }

  private async report(): Promise<void> {
    const clis = await Promise.all(HARNESS_CLI_PROVIDERS.map((provider) => this.state(provider)));
    this.emit({ type: 'harness.cli.report', clis });
  }

  // A first install has no old version to lose if DROIDEX quits halfway, so
  // unlike an update it streams its output for the onboarding log.
  private async install(provider: HarnessCliProvider, channel: InstallChannel): Promise<void> {
    const command = buildHarnessInstallCommand(provider, channel);
    if (this.busy.has(provider)) return;
    this.busy.add(provider);
    let exitCode: number;
    try {
      exitCode = await runStreaming(command, ({ stream, line }) => {
        this.emit({ type: 'harness.cli.install.progress', provider, stream, line });
      });
    } finally {
      this.busy.delete(provider);
    }
    const ok = exitCode === 0;
    this.emit({ type: 'harness.cli.install.done', provider, ok, exitCode });
    await this.report();
    if (ok) await this.afterChange();
  }

  private async update(provider: HarnessCliProvider): Promise<void> {
    if (!HARNESS_CLI_PROVIDERS.includes(provider)) {
      throw new Error(`No updatable CLI for provider: ${provider}`);
    }
    if (this.busy.has(provider)) return;
    const install = findInstall(provider);
    if (!install?.update) {
      await this.report();
      return;
    }
    this.busy.add(provider);
    let previousVersion: string | undefined;
    let lastLine: string | undefined;
    let exitCode: number;
    try {
      previousVersion = await installedVersion(provider, install.path);
      await this.report();
      ({ exitCode, lastLine } = await runUpdater(install.update));
    } finally {
      this.busy.delete(provider);
    }
    const ok = exitCode === 0;
    if (ok) {
      this.updateErrors.delete(provider);
    } else {
      // An updater's last output line usually names why it stopped.
      this.updateErrors.set(provider, lastLine ?? `Updater exited with code ${String(exitCode)}.`);
    }
    // An update can move where the CLI resolves: one run through the version
    // store writes the launcher back.
    const version = await installedVersion(provider, resolveHarnessPath(provider) ?? install.path);
    this.emit({
      type: 'harness.cli.update.done',
      provider,
      ok,
      ...(previousVersion ? { previousVersion } : {}),
      ...(version ? { version } : {}),
    });
    await this.report();
    if (ok) await this.afterChange();
  }

  private async state(provider: HarnessCliProvider): Promise<HarnessCliState> {
    const install = findInstall(provider);
    if (!install) return { provider, installed: false };
    const version = await installedVersion(provider, install.path);
    const updateError = this.updateErrors.get(provider);
    return {
      provider,
      installed: true,
      path: install.path,
      source: install.source,
      ...(version ? { version } : {}),
      updating: this.busy.has(provider),
      updatable: install.update !== null,
      ...(updateError ? { updateError } : {}),
    };
  }
}
