import type { ChildProcess } from 'node:child_process';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { constants as osConstants, setPriority } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const TASKPOLICY_PATH = '/usr/sbin/taskpolicy';
const BACKGROUND_PRIORITY = osConstants.priority.PRIORITY_BELOW_NORMAL;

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
  // native ENOENT/EACCES error instead of taskpolicy exiting with code 66.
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
  if (command.includes('/')) {
    return isRunnableFile(cwd ? resolve(cwd, command) : command);
  }
  const pathEnv = env ? env.PATH : process.env.PATH;
  if (!pathEnv) return false;
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    if (isRunnableFile(join(dir, command))) return true;
  }
  return false;
}

function isRunnableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}
