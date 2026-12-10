import type { ChildProcess } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  fstatSync,
  openSync,
  readSync,
  statSync,
} from 'node:fs';
import { constants as osConstants, setPriority } from 'node:os';
import { delimiter } from 'node:path';

const TASKPOLICY_PATH = '/usr/sbin/taskpolicy';
const DARWIN_DEFAULT_PATH = '/usr/bin:/bin';
const BACKGROUND_PRIORITY = osConstants.priority.PRIORITY_BELOW_NORMAL;
const MACH_HEADER_BYTES = 32;
const MH_MAGIC = 0xfeedface;
const MH_CIGAM = 0xcefaedfe;
const MH_MAGIC_64 = 0xfeedfacf;
const MH_CIGAM_64 = 0xcffaedfe;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const MH_EXECUTE = 2;
const MAX_FAT_ARCHS = 16;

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

  // `/usr/sbin/taskpolicy` is SIP-protected, so dyld strips `DYLD_*` from its
  // environment before exec. Fall back to direct spawn + setPriority whenever
  // the child environment carries any `DYLD_*` variable.
  if (hasDyldEnv(options.env)) return { command, args };

  const taskpolicy = options.taskpolicyPath ?? TASKPOLICY_PATH;
  if (command === taskpolicy || !hasRunnableTaskpolicy(taskpolicy)) return { command, args };

  // Only wrap resolved, verified native Mach-O executables so taskpolicy never
  // triggers `/bin/sh` fallback, hides ENOENT/ENOEXEC behind wrapper exit
  // codes, or resolves a different PATH/symlink target than preflight checked.
  // Keeping external native agent CLIs wrapped is deliberate on Apple Silicon,
  // where nice +10 alone provides no foreground preemption under CPU load; a
  // corrupt or unsigned Mach-O binary that passes header checks may still die
  // in taskpolicy instead of surfacing a direct spawn error.
  const target = resolveNativeExecutable(command, options.cwd, options.env);
  if (!target || target === taskpolicy) return { command, args };

  return {
    command: taskpolicy,
    args: ['-c', 'utility', '--', target, ...args],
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

function hasDyldEnv(env: NodeJS.ProcessEnv | undefined): boolean {
  const effective = env ?? process.env;
  for (const [key, value] of Object.entries(effective)) {
    if (key.startsWith('DYLD_') && value !== undefined) return true;
  }
  return false;
}

function hasRunnableTaskpolicy(taskpolicyPath: string): boolean {
  if (taskpolicyPath !== TASKPOLICY_PATH) return isVerifiedMachOExecutable(taskpolicyPath);
  defaultTaskpolicyRunnable ??= isVerifiedMachOExecutable(TASKPOLICY_PATH);
  return defaultTaskpolicyRunnable;
}

function resolveNativeExecutable(
  command: string,
  cwd: string | undefined,
  env: NodeJS.ProcessEnv | undefined,
): string | undefined {
  if (!command.trim()) return undefined;
  const baseDir = resolveBaseDir(cwd);
  let candidate: string | undefined;

  if (command.includes('/')) {
    candidate = joinRaw(baseDir, command);
  } else {
    const rawPath = env ? env.PATH : process.env.PATH;
    // Mirror POSIX/macOS posix_spawn: an omitted PATH falls back to _PATH_DEFPATH,
    // while an explicitly empty PATH disables search.
    const pathEnv = rawPath ?? DARWIN_DEFAULT_PATH;
    if (!pathEnv) return undefined;
    for (const dir of pathEnv.split(delimiter)) {
      const entry = joinPathEntry(baseDir, dir, command);
      // Stop at the first executable file posix_spawnp would attempt rather
      // than skipping past a shadowing non-native entry to a later PATH match.
      if (isExecutableFile(entry)) {
        candidate = entry;
        break;
      }
    }
  }

  if (!candidate || !isVerifiedMachOExecutable(candidate)) return undefined;
  return candidate;
}

function resolveBaseDir(cwd: string | undefined): string {
  if (!cwd) return process.cwd();
  return cwd.startsWith('/') ? cwd : joinRaw(process.cwd(), cwd);
}

// Concatenate paths without lexical `..` normalization so symlink/../ segments
// follow Darwin kernel resolution rather than path.resolve().
function joinRaw(base: string, segment: string): string {
  if (segment.startsWith('/')) return segment;
  return base.endsWith('/') ? `${base}${segment}` : `${base}/${segment}`;
}

function joinPathEntry(baseDir: string, dir: string, command: string): string {
  const dirPath = dir ? joinRaw(baseDir, dir) : baseDir;
  return dirPath.endsWith('/') ? `${dirPath}${command}` : `${dirPath}/${command}`;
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

function isVerifiedMachOExecutable(filePath: string): boolean {
  if (!isExecutableFile(filePath)) return false;
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 28) return false;
    return isMachOExecuteAt(fd, 0, stat.size) || hasFatMachOExecuteSlice(fd, stat.size);
  } catch {
    return false;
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

function hasFatMachOExecuteSlice(fd: number, fileSize: number): boolean {
  const fatHeader = Buffer.allocUnsafe(8);
  if (readSync(fd, fatHeader, 0, 8, 0) < 8) return false;
  const magic = fatHeader.readUInt32BE(0);
  if (magic !== FAT_MAGIC && magic !== FAT_MAGIC_64) return false;

  const archCount = fatHeader.readUInt32BE(4);
  if (archCount < 1 || archCount > MAX_FAT_ARCHS) return false;
  const isFat64 = magic === FAT_MAGIC_64;
  const entrySize = isFat64 ? 32 : 20;
  const tableEnd = 8 + archCount * entrySize;
  if (tableEnd > fileSize) return false;

  const table = Buffer.allocUnsafe(archCount * entrySize);
  if (readSync(fd, table, 0, table.length, 8) < table.length) return false;
  for (let i = 0; i < archCount; i++) {
    const slice = readFatSliceBounds(table, i * entrySize, isFat64);
    if (slice && slice.offset >= tableEnd && slice.offset + slice.size <= fileSize) {
      if (isMachOExecuteAt(fd, slice.offset, slice.size)) return true;
    }
  }
  return false;
}

function readFatSliceBounds(
  table: Buffer,
  base: number,
  isFat64: boolean,
): { offset: number; size: number } | undefined {
  const offset = isFat64 ? Number(table.readBigUInt64BE(base + 8)) : table.readUInt32BE(base + 8);
  const size = isFat64 ? Number(table.readBigUInt64BE(base + 16)) : table.readUInt32BE(base + 12);
  return Number.isSafeInteger(offset) && Number.isSafeInteger(size) ? { offset, size } : undefined;
}

function isMachOExecuteAt(fd: number, offset: number, sliceSize: number): boolean {
  if (offset < 0 || sliceSize < 28) return false;
  const header = Buffer.allocUnsafe(MACH_HEADER_BYTES);
  const bytesRead = readSync(fd, header, 0, Math.min(MACH_HEADER_BYTES, sliceSize), offset);
  if (bytesRead < 28) return false;

  const magic = header.readUInt32BE(0);
  let headerSize: number;
  let littleEndian: boolean;
  if (magic === MH_MAGIC) {
    headerSize = 28;
    littleEndian = false;
  } else if (magic === MH_CIGAM) {
    headerSize = 28;
    littleEndian = true;
  } else if (magic === MH_MAGIC_64) {
    headerSize = 32;
    littleEndian = false;
  } else if (magic === MH_CIGAM_64) {
    headerSize = 32;
    littleEndian = true;
  } else {
    return false;
  }
  if (bytesRead < headerSize) return false;

  const filetype = littleEndian ? header.readUInt32LE(12) : header.readUInt32BE(12);
  if (filetype !== MH_EXECUTE) return false;
  const ncmds = littleEndian ? header.readUInt32LE(16) : header.readUInt32BE(16);
  const sizeofcmds = littleEndian ? header.readUInt32LE(20) : header.readUInt32BE(20);
  return ncmds > 0 && sizeofcmds > 0 && headerSize + sizeofcmds <= sliceSize;
}
