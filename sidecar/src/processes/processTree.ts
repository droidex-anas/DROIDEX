import { execFile } from 'node:child_process';

export interface ProcessRecord {
  pid: number;
  ppid: number;
  startedAt: number;
  command: string;
}

export type CommandRunner = (file: string, args: string[], signal?: AbortSignal) => Promise<string>;

interface ProcessIdentity {
  startedAt: number;
  command?: string | undefined;
}

// `ps` start timestamps resolve to whole seconds; allow 2s for rounding and
// fork/sampling skew, and verify command identity whenever both sides report
// one so quick PID reuse running another process cannot match.
const START_TIME_TOLERANCE_MS = 2000;

const MONTHS: Partial<Record<string, number>> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

function unwrapShellCommand(command: string): string | null {
  const trimmed = command.trim();
  const tokens = trimmed.match(/\S+/g);
  if (!tokens || tokens.length < 2) return null;
  if (!/^(?:\S*\/)?(?:sh|zsh|bash|fish|dash)$/.test(tokens[0])) return null;
  let offset = tokens[0].length;
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    offset = trimmed.indexOf(token, offset) + token.length;
    if (token === '--' || !/^[+-]/.test(token)) return null;
    if (token.startsWith('--command=')) return token.slice('--command='.length).trim();
    if (token === '--command' || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(token)) {
      return trimmed.slice(offset).trim();
    }
    if (/^[+-][oO]$/.test(token) || token === '--rcfile' || token === '--init-file') {
      index += 1;
      if (index < tokens.length) {
        const nextToken = tokens[index];
        offset = trimmed.indexOf(nextToken, offset) + nextToken.length;
      }
    }
  }
  return null;
}

function commandsMatch(expected: string, observed: string): boolean {
  const left = expected.trim();
  const right = observed.trim();
  if (left === right) return true;
  return unwrapShellCommand(right) === left || unwrapShellCommand(left) === right;
}

export function sameProcess(
  expected: ProcessIdentity,
  observed: ProcessIdentity | undefined,
): boolean {
  if (observed === undefined) return false;
  if (Math.abs(expected.startedAt - observed.startedAt) >= START_TIME_TOLERANCE_MS) return false;
  const expectedCommand = expected.command?.trim();
  const observedCommand = observed.command?.trim();
  if (expectedCommand && observedCommand) return commandsMatch(expectedCommand, observedCommand);
  return true;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function defaultCommandRunner(
  file: string,
  args: string[],
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        maxBuffer: 8 * 1024 * 1024,
        timeout: 1000,
        killSignal: 'SIGKILL',
        signal,
        env: { ...process.env, LC_ALL: 'C' },
      },
      (error, stdout) => {
        if (error) reject(asError(error));
        else resolve(stdout);
      },
    );
  });
}

// `lsof` exits 1 both when nothing is listening and when it prints a warning
// alongside perfectly good output, so stdout is authoritative whenever it is
// non-empty. Exit 1 without diagnostics is the normal no-listeners result.
export function tolerantCommandRunner(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (stdout) resolve(stdout);
      else if (error?.code === 1 && !stderr.trim()) resolve('');
      else if (error) reject(asError(error));
      else resolve('');
    });
  });
}

// `ps` prints elapsed time as `[[dd-]hh:]mm:ss` (e.g. `05:12`, `21:12:36`,
// `2-03:04:05`). Returns null when `text` does not match that shape.
export function parseElapsedSeconds(text: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text);
  if (!match) return null;
  const days = match[1] ? Number(match[1]) : 0;
  const hours = match[2] ? Number(match[2]) : 0;
  const minutes = Number(match[3]);
  const seconds = Number(match[4]);
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

// Parses POSIX C-locale `ps lstart` timestamps (e.g. `Mon Apr  3 09:20:26 2026`).
export function parseStartTimestamp(text: string): number | null {
  const match =
    /^(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(
      text.trim(),
    );
  if (!match) return null;
  const month = MONTHS[match[1]];
  if (month === undefined) return null;
  const day = Number(match[2]);
  const hours = Number(match[3]);
  const minutes = Number(match[4]);
  const seconds = Number(match[5]);
  const year = Number(match[6]);
  const parsed = new Date(year, month, day, hours, minutes, seconds);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month ||
    parsed.getDate() !== day ||
    parsed.getHours() !== hours ||
    parsed.getMinutes() !== minutes ||
    parsed.getSeconds() !== seconds
  ) {
    return null;
  }
  return parsed.getTime();
}

// Supports both `ps -axo pid=,ppid=,lstart=,command=` (stable kernel start
// timestamp, portable to macOS and Linux) and legacy `etime=` rows.
export function parsePsTable(stdout: string, now: number): ProcessRecord[] {
  const rows: ProcessRecord[] = [];
  for (const line of stdout.split('\n')) {
    const lstartMatch =
      /^\s*(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/.exec(
        line,
      );
    if (lstartMatch) {
      const startedAt = parseStartTimestamp(lstartMatch[3]);
      if (startedAt === null) continue;
      rows.push({
        pid: Number(lstartMatch[1]),
        ppid: Number(lstartMatch[2]),
        startedAt,
        command: lstartMatch[4].trim(),
      });
      continue;
    }
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const elapsedSeconds = parseElapsedSeconds(match[3]);
    if (elapsedSeconds === null) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      startedAt: now - elapsedSeconds * 1000,
      command: match[4].trim(),
    });
  }
  return rows;
}

export function descendantsOf(
  table: readonly ProcessRecord[],
  roots: Iterable<number>,
): ProcessRecord[] {
  const byParent = new Map<number, ProcessRecord[]>();
  for (const row of table) {
    const siblings = byParent.get(row.ppid);
    if (siblings) siblings.push(row);
    else byParent.set(row.ppid, [row]);
  }
  const out: ProcessRecord[] = [];
  const queue = Array.from(roots);
  while (queue.length > 0) {
    const parent = queue[queue.length - 1];
    queue.pop();
    for (const child of byParent.get(parent) ?? []) {
      out.push(child);
      queue.push(child.pid);
    }
  }
  return out;
}

export async function listProcesses(
  run: CommandRunner,
  now: () => number,
  signal?: AbortSignal,
): Promise<ProcessRecord[]> {
  if (process.platform === 'win32') return [];
  const stdout = await run('ps', ['-axo', 'pid=,ppid=,lstart=,command='], signal);
  return parsePsTable(stdout, now());
}
