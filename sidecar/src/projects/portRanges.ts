import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FIRST_PORT = 4100;
const BLOCK_SIZE = 10;
const LAST_PORT = 65535;

export interface PortRange {
  readonly start: number;
  readonly end: number;
}

export function parsePortRange(value: string | undefined): PortRange | undefined {
  const match = /^(\d{1,5})-(\d{1,5})$/.exec(value?.trim() ?? '');
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start > 0 && start <= end && end <= LAST_PORT ? { start, end } : undefined;
}

export function portRangeEnv({ start, end }: PortRange) {
  const first = String(start);
  const last = String(end);
  return {
    DROIDEX_PORT_RANGE: `${first}-${last}`,
    DROIDEX_PORT_START: first,
    DROIDEX_PORT_END: last,
  };
}

export class PortRanges {
  private readonly ranges = new Map<string, { range: PortRange; path: string }>();

  constructor(private readonly leaseDir = join(tmpdir(), 'droidex-project-worker-ports')) {}

  keys() {
    return this.ranges.keys();
  }

  get(task: string): PortRange | undefined {
    return this.ranges.get(task)?.range;
  }

  release(task: string): void {
    const held = this.ranges.get(task);
    if (!held) return;
    rmSync(held.path, { force: true });
    this.ranges.delete(task);
  }

  reserve(task: string, range: PortRange): boolean {
    const held = this.get(task);
    if (held) return held.start === range.start && held.end === range.end;

    mkdirSync(this.leaseDir, { recursive: true, mode: 0o700 });
    const name = `${portRangeEnv(range).DROIDEX_PORT_RANGE}.${String(process.pid)}.${randomUUID()}`;
    const path = join(this.leaseDir, name);
    writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
    // Publish before looking for contenders: neither of two overlapping claims can
    // miss the other unless it scanned first. Unique names let us reap dead claims
    // without ever unlinking a replacement made by another allocator.
    try {
      for (const entry of readdirSync(this.leaseDir)) {
        if (entry === name) continue;
        const match = /^(\d{1,5})-(\d{1,5})\.(\d+)\.[0-9a-f-]{36}$/.exec(entry);
        if (!match || Number(match[1]) > range.end || Number(match[2]) < range.start) continue;
        const pid = Number(match[3]);
        if (pid < 1 || pid > 0x7fffffff) continue;
        if (isAlive(pid)) return false;
        rmSync(join(this.leaseDir, entry), { force: true });
      }
      this.ranges.set(task, { range, path });
      return true;
    } finally {
      if (!this.ranges.has(task)) rmSync(path, { force: true });
    }
  }

  allocate(task: string, preferred?: PortRange): PortRange {
    const held = this.get(task);
    if (held) return held;
    if (preferred && this.reserve(task, preferred)) return preferred;
    for (let start = FIRST_PORT; start + BLOCK_SIZE - 1 <= LAST_PORT; start += BLOCK_SIZE) {
      const range = { start, end: start + BLOCK_SIZE - 1 };
      if (this.reserve(task, range)) return range;
    }
    throw new Error('No Project worker port ranges are available.');
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false;
    if (error instanceof Error && 'code' in error && error.code === 'EPERM') return true;
    throw error;
  }
}
