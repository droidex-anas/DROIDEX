import type { ChildProcess } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  openSync,
  readSync,
  statSync,
} from 'node:fs';
import { constants as osConstants, setPriority } from 'node:os';
import { delimiter, resolve } from 'node:path';

const TASKPOLICY_PATH = '/usr/sbin/taskpolicy';
const DARWIN_DEFAULT_PATH = '/usr/bin:/bin';
const BACKGROUND_PRIORITY = osConstants.priority.PRIORITY_BELOW_NORMAL;
const SHEBANG_PROBE_BYTES = 256;
// Mach-O 32/64 and Universal Fat 32/64 headers (big- and little-endian).
const DARWIN_BINARY_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca,
]);

let defaultTaskpolicyRunnable: boolean | undefined;

export interface BackgroundInvocationOptions {
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  platform?: NodeJS.Platform | undefined;
  taskpolicyPath?: string | undefined;
}

export interface BackgroundInvocation {
  command: string;
  args: readonly string[];
}

// On Apple Silicon macOS, POSIX nice alone keeps threads in the default QoS
// band (Mach pri 31), where parallel agent builds still compete with the
// Electron UI and WindowServer. Launching through `taskpolicy -c utility`
// clamps the process and its entire descendant tree to QOS_CLASS_UTILITY
// (Mach pri 20) via an in-place posix_spawn exec (same PID, signals, stdio,
// and exit code): idle work uses P-cores at full speed while foreground UI
// preempts it immediately.
export function backgroundInvocation(
  command: string,
  args: readonly string[],
  options: BackgroundInvocationOptions = {},
): BackgroundInvocation {
  const platform = options.platform ?? process.platform;
  if (platform !== 'darwin') return { command, args };

  const taskpolicy = options.taskpolicyPath ?? TASKPOLICY_PATH;
  if (command === taskpolicy || !hasRunnableTaskpolicy(taskpolicy)) return { command, args };
  // Leave missing or unexecutable targets unwrapped so spawn() surfaces the
  // native ENOENT/EACCES/ENOEXEC error instead of taskpolicy exiting with code 66.
  if (!isRunnableCommand(command, options.cwd, options.env)) return { command, args };

  return {
    command: taskpolicy,
    args: ['-c', 'utility', '--', command, ...args],
  };
}

// Lowers OS scheduling priority for a spawned background process and every
// child it subsequently spawns (POSIX nice +10 on macOS/Linux,
// BELOW_NORMAL_PRIORITY_CLASS on Windows). Never throws if the process already
// exited, failed to spawn, or the host denies priority changes.
export function applyBackgroundPriority(
  target: number | Pick<ChildProcess, 'pid'> | undefined,
  setProcessPriority: (pid: number, priority: number) => void = setPriority,
): boolean {
  const pid = typeof target === 'number' ? target : target?.pid;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    setProcessPriority(pid, BACKGROUND_PRIORITY);
    return true;
  } catch {
    return false;
  }
}

function hasRunnableTaskpolicy(taskpolicyPath: string): boolean {
  if (taskpolicyPath !== TASKPOLICY_PATH) return isRunnableFile(taskpolicyPath);
  defaultTaskpolicyRunnable ??= isRunnableFile(TASKPOLICY_PATH);
  return defaultTaskpolicyRunnable;
}

function isRunnableCommand(
  command: string,
  cwd: string | undefined,
  env: NodeJS.ProcessEnv | undefined,
): boolean {
  if (!command.trim()) return false;
  const baseDir = cwd ?? process.cwd();
  if (command.includes('/')) {
    return isRunnableFile(resolve(baseDir, command));
  }
  const rawPath = env ? env.PATH : process.env.PATH;
  // Mirror POSIX/macOS posix_spawn: an omitted PATH falls back to _PATH_DEFPATH,
  // while an explicitly empty PATH disables search.
  const pathEnv = rawPath ?? DARWIN_DEFAULT_PATH;
  if (!pathEnv) return false;
  for (const dir of pathEnv.split(delimiter)) {
    if (isRunnableFile(resolve(baseDir, dir || '.', command))) return true;
  }
  return false;
}

function isRunnableFile(filePath: string): boolean {
  if (!isExecutableFile(filePath)) return false;
  return hasSupportedExecutableHeader(filePath);
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Only wrap native Mach-O binaries and scripts with a valid absolute `#!`
// interpreter. Direct Darwin exec rejects headerless scripts with ENOEXEC,
// whereas taskpolicy's posix_spawnp falls back to `/bin/sh`.
function hasSupportedExecutableHeader(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(SHEBANG_PROBE_BYTES);
    const bytesRead = readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead >= 4 && DARWIN_BINARY_MAGICS.has(buf.readUInt32BE(0))) return true;
    if (bytesRead < 2 || buf[0] !== 0x23 || buf[1] !== 0x21) return false;
    const header = buf.toString('utf8', 2, bytesRead);
    const lineEnd = header.search(/[\r\n]/);
    const line = (lineEnd >= 0 ? header.slice(0, lineEnd) : header).trimStart();
    const interpreter = line.split(/[ \t]/, 1)[0] ?? '';
    return interpreter.startsWith('/') && isExecutableFile(interpreter);
  } catch (error) {
    // Execute-only native binaries (e.g. mode 0111) pass X_OK and exec cleanly
    // even though open('r') fails with EACCES/EPERM.
    const code = errorCode(error);
    return code === 'EACCES' || code === 'EPERM';
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failures on a probe handle.
      }
    }
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code: unknown = Reflect.get(error, 'code');
  return typeof code === 'string' ? code : undefined;
}
