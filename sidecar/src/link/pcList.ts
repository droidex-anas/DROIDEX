import type { AddedPc, PcKind, RemovedPc, SignedList } from '@droidex/protocol/wire';
import { fingerprint, signIdentity, verifyIdentity } from '../../../packages/remote/src/index.js';
import type { LinkState, LinkStore } from './linkStore.js';

export type ListedPc = LinkState['added'][number];

const addText = (id: string, pc: Omit<AddedPc, 'key' | 'signature'>) =>
  `droidex-link:add:1|${JSON.stringify([id, pc.name, pc.kind, pc.addedAt, pc.addedBy])}`;
const removeText = (pc: Omit<RemovedPc, 'signature'>) =>
  `droidex-link:remove:1|${JSON.stringify([pc.id, pc.removedAt, pc.removedBy])}`;

/**
 * The PCs linked with this one. An entry counts only while this PC or a listed
 * computer vouches for it with a signature, and a removed key never comes back.
 */
export class PcList {
  /** Called after a PC was added or removed here or by another computer. */
  onChange: () => void = () => undefined;

  constructor(private readonly store: LinkStore) {}

  get pcs(): readonly ListedPc[] {
    return this.store.state.added;
  }
  get(id: string): ListedPc | undefined {
    return this.pcs.find((pc) => pc.id === id);
  }
  removal(id: string): RemovedPc | undefined {
    return this.store.state.removed.find((pc) => pc.id === id);
  }
  mayControl(id: string): boolean {
    return this.get(id)?.kind === 'computer' && !this.store.state.mayNotControl.includes(id);
  }

  async setMayControl(id: string, allowed: boolean): Promise<void> {
    await this.store.change((draft) => {
      const pc = draft.added.find((item) => item.id === id);
      if (pc?.kind !== 'computer')
        throw new Error('Only a computer on your list can control this one. A worker never can.');
      draft.mayNotControl = draft.mayNotControl.filter((item) => item !== id);
      if (!allowed) draft.mayNotControl.push(id);
    });
  }

  async add(pc: Pick<AddedPc, 'key' | 'name' | 'kind'>): Promise<void> {
    const id = await fingerprint(pc.key);
    await this.edit(async (draft) => {
      if (id === this.store.id) throw new Error('A PC can’t join itself.');
      if (isRemoved(draft, id)) throw new Error('This PC was removed. It has to join again.');
      if (isListed(draft, id)) return;
      const name = freeName(pc.name, draft);
      draft.added.push(await this.signAdded(id, { ...pc, name, addedAt: Date.now() }));
    });
  }

  /** Joins the list of the computer that made the link, as the kind it chose. */
  async joinAs(kind: PcKind, inviter: Pick<AddedPc, 'key' | 'name'>): Promise<void> {
    const id = await fingerprint(inviter.key);
    await this.edit(async (draft) => {
      const entry = { ...inviter, kind: 'computer' as const, addedAt: Date.now() };
      draft.kind = kind;
      draft.added = [await this.signAdded(id, entry)];
    });
  }

  /** Returns the names of PCs that stay although the removed one had added them. */
  async remove(id: string): Promise<string[]> {
    let kept: string[] = [];
    await this.edit(async (draft) => {
      if (!isListed(draft, id)) throw new Error('This PC is not on your list.');
      const added = draft.added.filter((pc) => pc.addedBy === id);
      kept = added.map((pc) => pc.name);
      const signed = await Promise.all(added.map((pc) => this.signAdded(pc.id, pc)));
      draft.added = [...draft.added.filter((pc) => pc.addedBy !== id), ...signed];
      await this.applyRemoval(draft, await this.signRemoved({ id, removedAt: Date.now() }));
    });
    return kept;
  }

  /** What another PC needs to know. A worker only hears about computers. */
  signedListFor(kind: PcKind): SignedList {
    const shared = this.pcs.filter((pc) => kind === 'computer' || pc.kind === 'computer');
    return {
      added: shared.map(({ key, name, kind, addedAt, addedBy, signature }) => ({
        key,
        name,
        kind,
        addedAt,
        addedBy,
        signature,
      })),
      removed: [...this.store.state.removed],
    };
  }

  /** Takes over what another computer knows, as far as it is signed by one still on the list. */
  async merge(list: SignedList): Promise<void> {
    const { added, removed } = await this.verified(list);
    await this.edit(async (draft) => {
      // One entry can make the next one count, in any order, so go on until nothing changes.
      for (let changed = true; changed; ) {
        changed = false;
        for (const entry of removed) {
          if (isRemoved(draft, entry.id) || !this.mayVouch(draft, entry.removedBy)) continue;
          await this.applyRemoval(draft, entry);
          changed = true;
        }
        for (const pc of added) {
          if (isListed(draft, pc.id) || isRemoved(draft, pc.id)) continue;
          if (!this.mayVouch(draft, pc.addedBy)) continue;
          draft.added.push(pc);
          changed = true;
        }
      }
    });
  }

  private async edit(change: (draft: LinkState) => Promise<void>): Promise<void> {
    const before = this.store.state;
    await this.store.change(change);
    if (this.store.state !== before) this.onChange();
  }

  private mayVouch(state: LinkState, id: string): boolean {
    return id === this.store.id || state.added.some((pc) => pc.id === id && pc.kind === 'computer');
  }

  private async applyRemoval(draft: LinkState, entry: RemovedPc): Promise<void> {
    // The remover may itself have been added by the PC it removes. It was trusted
    // until now, so this PC vouches for it from here on.
    const remover = draft.added.find((pc) => pc.id === entry.removedBy);
    if (remover && remover.addedBy !== this.store.id)
      Object.assign(remover, await this.signAdded(remover.id, remover));

    draft.removed.push(entry);
    draft.mayNotControl = draft.mayNotControl.filter((id) => id !== entry.id);
    draft.added = draft.added.filter((pc) => pc.id !== entry.id);
    for (let count = -1; count !== draft.added.length; ) {
      count = draft.added.length;
      draft.added = draft.added.filter((pc) => this.mayVouch(draft, pc.addedBy));
    }
    // What a removed computer had removed stays removed, now in this PC's name.
    draft.removed = await Promise.all(
      draft.removed.map((old) =>
        this.mayVouch(draft, old.removedBy) ? Promise.resolve(old) : this.signRemoved(old),
      ),
    );
  }

  private async signAdded(
    id: string,
    { key, name, kind, addedAt }: Omit<AddedPc, 'addedBy' | 'signature'>,
  ): Promise<ListedPc> {
    const entry = { name, kind, addedAt, addedBy: this.store.id };
    return { id, key, ...entry, signature: await this.sign(addText(id, entry)) };
  }
  private async signRemoved({
    id,
    removedAt,
  }: Pick<RemovedPc, 'id' | 'removedAt'>): Promise<RemovedPc> {
    const entry = { id, removedAt, removedBy: this.store.id };
    return { ...entry, signature: await this.sign(removeText(entry)) };
  }
  private sign(text: string): Promise<string> {
    return signIdentity(this.store.identity.privateKey, text);
  }

  /** The entries that carry a true signature of the PC they name. Whether it may vouch is open. */
  private async verified(list: SignedList): Promise<{ added: ListedPc[]; removed: RemovedPc[] }> {
    const named = await Promise.all(
      list.added.map(async (pc) => ({ ...pc, id: await fingerprint(pc.key) })),
    );
    const keys = new Map<string, JsonWebKey>([...named, ...this.pcs].map((pc) => [pc.id, pc.key]));
    keys.set(this.store.id, this.store.identity.publicKey);
    const signed = async (by: string, text: string, signature: string) => {
      const key = keys.get(by);
      // A malformed key or signature throws, which is as good as a wrong one.
      return key ? verifyIdentity(key, text, signature).catch(() => false) : false;
    };
    const checks = await Promise.all(
      named.map((pc) => signed(pc.addedBy, addText(pc.id, pc), pc.signature)),
    );
    const removals = list.removed.filter((entry) => !this.removal(entry.id));
    const removalChecks = await Promise.all(
      removals.map((entry) => signed(entry.removedBy, removeText(entry), entry.signature)),
    );
    return {
      added: named.filter((pc, index) => checks[index] && pc.id !== this.store.id),
      removed: removals.filter((_, index) => removalChecks[index]),
    };
  }
}

function isListed(state: LinkState, id: string): boolean {
  return state.added.some((pc) => pc.id === id);
}
function isRemoved(state: LinkState, id: string): boolean {
  return state.removed.some((pc) => pc.id === id);
}

/** `name`, or `name 2` and so on when another PC already has it. */
function freeName(name: string, state: LinkState): string {
  const taken = (candidate: string) =>
    state.added.some((pc) => pc.name.toLowerCase() === candidate.toLowerCase());
  let candidate = name;
  for (let number = 2; taken(candidate); number++) candidate = `${name} ${String(number)}`;
  return candidate;
}
