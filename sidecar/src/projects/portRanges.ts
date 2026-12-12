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
  private readonly ranges = new Map<string, PortRange>();

  keys() {
    return this.ranges.keys();
  }

  get(task: string): PortRange | undefined {
    return this.ranges.get(task);
  }

  release(task: string): void {
    this.ranges.delete(task);
  }

  reserve(task: string, range: PortRange): boolean {
    for (const [other, held] of this.ranges) {
      if (task !== other && range.start <= held.end && held.start <= range.end) return false;
    }
    this.ranges.set(task, range);
    return true;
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
