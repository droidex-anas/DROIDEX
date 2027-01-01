import { timingSafeEqual } from 'node:crypto';
import {
  LINK_JOIN_TTL_MS,
  parseJoinLink,
  parsePcInfo,
  type ParsedJoinLink,
  type PcInfo,
  type PcKind,
} from '../../../packages/protocol/src/link.js';
import { encodeBase64 } from '../../../packages/remote/src/index.js';

export interface ActiveInvite {
  secret: string;
  kind: PcKind;
  createdAt: number;
  expiresAt: number;
}

export interface PendingAllow {
  pc: PcInfo;
  requestedAt: number;
  expiresAt: number;
}

const MAX_ACTIVE_INVITES = 16;
const MAX_PENDING_ALLOWS = 16;

function secretsMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Manages one-time ten-minute join links and pending computer Allow requests. */
export class JoinManager {
  private invites: ActiveInvite[] = [];
  private pending = new Map<string, PendingAllow>();

  constructor(
    private readonly me: Pick<PcInfo, 'address' | 'id' | 'kind'>,
    private readonly now: () => number = Date.now,
  ) {}

  createInvite(kind: PcKind): { link: string; expiresAt: number } {
    if (this.me.kind !== 'computer') {
      throw new Error('Workers cannot create invite links. Run invite on a computer instead.');
    }
    this.prune();
    if (this.invites.length >= MAX_ACTIVE_INVITES) {
      this.invites.shift();
    }
    const secret = encodeBase64(crypto.getRandomValues(new Uint8Array(24)));
    const createdAt = this.now();
    const expiresAt = createdAt + LINK_JOIN_TTL_MS;
    this.invites.push({ secret, kind, createdAt, expiresAt });
    return { link: `${this.me.address}.${this.me.id}.${secret}`, expiresAt };
  }

  /** Consumes a matching invite once; returns the invited kind or null if invalid/expired/used. */
  consumeInvite(secret: string): PcKind | null {
    this.prune();
    const idx = this.invites.findIndex((inv) => secretsMatch(inv.secret, secret));
    if (idx === -1) return null;
    const [matched] = this.invites.splice(idx, 1);
    return matched.kind;
  }

  recordPendingAllow(pc: PcInfo): PendingAllow {
    this.prune();
    const clean = parsePcInfo(pc);
    if (this.pending.size >= MAX_PENDING_ALLOWS && !this.pending.has(clean.id)) {
      const oldestKey = this.pending.keys().next().value;
      if (oldestKey) this.pending.delete(oldestKey);
    }
    const requestedAt = this.now();
    const entry: PendingAllow = {
      pc: { ...clean, kind: 'computer' },
      requestedAt,
      expiresAt: requestedAt + LINK_JOIN_TTL_MS,
    };
    this.pending.set(clean.id, entry);
    return entry;
  }

  listPendingAllows(): PendingAllow[] {
    this.prune();
    return [...this.pending.values()];
  }

  takePendingAllow(nameOrId: string): PendingAllow | null {
    this.prune();
    const trimmed = nameOrId.trim();
    const direct = this.pending.get(trimmed);
    if (direct) {
      this.pending.delete(trimmed);
      return direct;
    }
    const lower = trimmed.toLowerCase();
    for (const [id, entry] of this.pending) {
      if (
        entry.pc.name.toLowerCase() === lower ||
        entry.pc.address.toLowerCase() === lower
      ) {
        this.pending.delete(id);
        return entry;
      }
    }
    return null;
  }

  static parseLink(raw: string): ParsedJoinLink {
    return parseJoinLink(raw);
  }

  private prune(): void {
    const current = this.now();
    this.invites = this.invites.filter((inv) => inv.expiresAt > current);
    for (const [id, entry] of this.pending) {
      if (entry.expiresAt <= current) this.pending.delete(id);
    }
  }
}
