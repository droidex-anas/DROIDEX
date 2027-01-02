import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { Duplex } from 'node:stream';
import type { WaitForTerminalExitResponse } from '@agentclientprotocol/sdk';
import { streamingInvocation } from '../../CliInstaller.js';
import { resolveOnPathSync } from '../../Environment.js';
import { tolerantCommandRunner } from '../../processes/processTree.js';
import {
  applyBackgroundPriority,
  backgroundInvocation,
} from '../../processes/subprocessPriority.js';

// The group leader execs the command, so its exit status reaches the sidecar
// untouched. A watcher forked before the exec stays in the group until
// release: a process group id cannot be reused while a member lives, and only
// a member may signal the group. Fd 3 is a socket to the sidecar: when the
// sidecar ends it (release, or the sidecar is gone) the watcher terminates the
// group, gives the command a second, then kills the group, itself included,
// which closes the socket. It ignores SIGTERM so a command that signals its
// own group (`kill 0`) cannot end the watch. The leader reports on the same
// socket whether the command exists before it execs it, and the watcher's pid.
const GROUP_OWNER = `
watcher=$( (
  trap '' TERM
  read -r _ <&3
  kill -s TERM 0
  i=0
  while [ $i -lt 10 ] && kill -0 $$; do sleep 0.1; i=$((i + 1)); done
  kill -s KILL 0
) >/dev/null 2>&1 & echo $! )
command -v -- "$1" >/dev/null 2>&1 || { echo missing >&3; exit 127; }
echo "started $watcher" >&3
exec "$@" 3>&-
`;

async function waitForGroupExit(pgid: number): Promise<void> {
  const deadline = Date.now() + 3000;
  for (;;) {
    const table = await tolerantCommandRunner('ps', ['-axo', 'pgid=,stat=']);
    const running = table.split('\n').some((line) => {
      const row = /^\s*(\d+)\s+(\S+)/.exec(line);
      return row !== null && Number(row[1]) === pgid && !row[2].startsWith('Z');
    });
    if (!running) return;
    if (Date.now() >= deadline) throw new Error('Devin terminal process group did not exit.');
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
}

function spawnGroupLeader(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): ChildProcess {
  const argv = args.length === 0 ? ['/bin/sh', '-c', command] : [command, ...args];
  const launch = backgroundInvocation('/bin/sh', ['-c', GROUP_OWNER, 'sh', ...argv], { cwd, env });
  return spawn(launch.command, launch.args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    detached: true,
  });
}

function spawnOnWindows(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): ChildProcess {
  const shell = args.length === 0;
  const invocation = shell
    ? { command, args }
    : streamingInvocation({ command: resolveOnPathSync(command) ?? command, args });
  return spawn(invocation.command, invocation.args, {
    cwd,
    env,
    shell,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  });
}

export class DevinTerminalProcess {
  private stopping?: Promise<void>;
  private ended = false;
  private commandExited = false;
  private watcherPid?: number;
  private readonly watcher?: Duplex;
  readonly child: ChildProcess;
  readonly displayCommand: string;
  readonly started: Promise<void>;
  readonly exited: Promise<WaitForTerminalExitResponse>;
  readonly closed: Promise<void>;

  constructor(
    command: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    output: (text: string) => void,
  ) {
    this.displayCommand = `devin-terminal ${command}`;
    // Windows has no process groups to own: the command runs directly.
    const child =
      process.platform === 'win32'
        ? spawnOnWindows(command, args, cwd, env)
        : spawnGroupLeader(command, args, cwd, env);
    applyBackgroundPriority(child);
    this.child = child;
    const watcher = child.stdio[3];
    if (watcher instanceof Duplex) this.watcher = watcher.resume();
    this.started = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', () => {
        const fail = () => {
          reject(new Error(`${command} exited before it started.`));
        };
        // A fast command can exit before its report on fd 3 arrives; the report wins.
        if (this.watcher) setTimeout(fail, 1000).unref();
        else fail();
      });
      if (!this.watcher) child.once('spawn', resolve);
      else
        this.watcher.once('data', (report: Buffer) => {
          const started = /^started (\d+)/.exec(report.toString());
          if (!started) {
            reject(new Error(`${command} was not found.`));
            return;
          }
          this.watcherPid = Number(started[1]);
          resolve();
        });
    });
    const outputClosed = Promise.all(
      [child.stdout, child.stderr].map(
        (stream) =>
          new Promise((resolve) => {
            stream?.setEncoding('utf8').on('data', output).once('close', resolve);
          }),
      ),
    );
    this.exited = new Promise((resolve) => {
      child.once('exit', (exitCode, signal) => {
        this.commandExited = true;
        const report = () => {
          resolve({ exitCode, signal });
        };
        // Background jobs may keep the output open; it gets a second to drain.
        const drain = setTimeout(report, 1000);
        void outputClosed.then(() => {
          clearTimeout(drain);
          report();
        });
      });
    });
    // Node closes the child once every stdio stream has, the watcher's included.
    this.closed = new Promise((resolve) => {
      child.once('close', () => {
        this.ended = true;
        resolve();
      });
    });
  }

  isAlive(): boolean {
    return !this.ended;
  }

  /**
   * The process that owns this terminal's work: the command while it runs,
   * then the watcher, which holds the group and any background jobs until
   * release.
   */
  get ownerPid(): number | undefined {
    return this.commandExited ? this.watcherPid : this.child.pid;
  }

  stop(): Promise<void> {
    this.stopping ??= this.stopGroup().catch((error: unknown) => {
      this.stopping = undefined;
      throw error;
    });
    return this.stopping;
  }

  private async stopGroup(): Promise<void> {
    if (!this.watcher) {
      if (this.child.exitCode === null && this.child.signalCode === null) {
        if (process.platform === 'win32' && this.child.pid !== undefined) {
          execFile(
            'taskkill',
            ['/T', '/F', '/PID', String(this.child.pid)],
            { windowsHide: true },
            () => {
              this.child.kill();
            },
          );
        } else {
          this.child.kill();
        }
      }
      const dropOutput = setTimeout(() => {
        this.child.stdout?.destroy();
        this.child.stderr?.destroy();
      }, 1000);
      await this.closed;
      clearTimeout(dropOutput);
      return;
    }
    this.watcher.end();
    // A child that left the group (setsid, a daemon) survives the watcher and
    // can hold the output open for good; after a second, stop reading it.
    const dropOutput = setTimeout(() => {
      this.child.stdout?.destroy();
      this.child.stderr?.destroy();
    }, 1000);
    await this.closed;
    clearTimeout(dropOutput);
    if (this.child.pid !== undefined) await waitForGroupExit(this.child.pid);
  }
}
