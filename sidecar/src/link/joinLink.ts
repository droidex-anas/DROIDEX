import { pcIdSchema } from '@droidex/protocol/wire';
import type { LinkHello, PcKind, RemovedPc } from '@droidex/protocol/wire';
import { randomNonce } from '../../../packages/remote/src/index.js';
import type { PcList } from './pcList.js';

const JOIN_MS = 10 * 60_000;
const PREFIX = 'droidex';

/** A refusal, in words for the user of the PC that is refused. */
export class Refused extends Error {
  constructor(
    reason: string,
    /** The signed entry that removed this PC, if that is why. */
    readonly removal?: RemovedPc,
  ) {
    super(reason);
  }
}

/** Reads `droidex.<fingerprint of the computer that made it>.<one-time secret>`. */
export function readJoinLink(text: string): { id: string; secret: string } {
  const [prefix, id, secret, ...rest] = text.trim().split('.');
  if (prefix !== PREFIX || !pcIdSchema.safeParse(id).success || !secret || rest.length > 0)
    throw new Error('This is not a join link. Copy the whole link from your computer.');
  return { id, secret };
}

interface Asking {
  name: string;
  /** True once the user allowed it, false when they did not or ten minutes went by. */
  allowed: Promise<boolean>;
  decide: (allowed: boolean) => void;
}

/** The join links this computer made, and the computers that wait for its user's Allow. */
export class JoinLinks {
  // Only in memory: a restart makes every open link useless.
  private readonly links = new Map<string, { kind: PcKind; until: number }>();
  private readonly asking = new Map<string, Asking & { pc: Pick<LinkHello, 'key' | 'name'> }>();

  constructor(
    private readonly list: PcList,
    private readonly ownName: string,
  ) {}

  create(ownId: string, kind: PcKind): string {
    for (const [secret, { until }] of this.links)
      if (until <= Date.now()) this.links.delete(secret);
    const secret = randomNonce();
    this.links.set(secret, { kind, until: Date.now() + JOIN_MS });
    return `${PREFIX}.${ownId}.${secret}`;
  }

  /** The computers waiting for Allow. */
  get waiting(): { id: string; name: string }[] {
    return [...this.asking].map(([id, { name }]) => ({ id, name }));
  }

  /** Returns once the caller is on the list, and throws `Refused` if it does not get there. */
  async admit(id: string, hello: LinkHello, onWaiting: () => void): Promise<void> {
    if (this.list.get(id)) return;
    const removal = this.list.removal(id);
    if (removal)
      throw new Refused(
        `This PC was removed from ${this.ownName}’s list. To link it again, make a new link on ${this.ownName} and join with it.`,
        removal,
      );
    // A computer that lost its line while waiting comes back with the same key.
    const asking = this.asking.get(id) ?? (await this.useLink(id, hello));
    if (!asking) return;
    onWaiting();
    if (!(await asking.allowed)) throw new Refused(`${this.ownName} did not allow this computer.`);
  }

  async allow(id: string): Promise<void> {
    const asking = this.asking.get(id);
    if (!asking) throw new Error('This computer is no longer waiting. Make a new link for it.');
    await this.list.add({ key: asking.pc.key, name: asking.pc.name, kind: 'computer' });
    asking.decide(true);
  }

  /** Turns a waiting computer away. Returns false when it was not waiting. */
  turnAway(id: string): boolean {
    const asking = this.asking.get(id);
    asking?.decide(false);
    return asking !== undefined;
  }

  /** Spends the link the caller brought. A worker is in at once, a computer has to wait. */
  private async useLink(id: string, hello: LinkHello): Promise<Asking | null> {
    if (!hello.join)
      throw new Refused(
        `${this.ownName} does not have this PC on its list. If you just added it, try again in a moment. Otherwise join with a new link.`,
      );
    const link = this.links.get(hello.join);
    this.links.delete(hello.join);
    if (!link || link.until <= Date.now())
      throw new Refused(
        `This link was already used or is older than ten minutes. Make a new one on ${this.ownName}.`,
      );
    if (link.kind === 'computer') return this.ask(id, hello);
    await this.list.add({ key: hello.key, name: hello.name, kind: 'worker' });
    return null;
  }

  private ask(id: string, { key, name }: LinkHello): Asking {
    let decide: Asking['decide'] = () => undefined;
    const allowed = new Promise<boolean>((resolve) => {
      decide = resolve;
    });
    const timer = setTimeout(() => {
      decide(false);
    }, JOIN_MS);
    timer.unref();
    void allowed.then(() => {
      clearTimeout(timer);
      this.asking.delete(id);
    });
    const asking = { name, pc: { key, name }, allowed, decide };
    this.asking.set(id, asking);
    return asking;
  }
}
