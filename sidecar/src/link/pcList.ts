import type { AddedPc, PcKind, RemovedPc, SignedList } from '@droidex/protocol/wire';
import { fingerprint, signIdentity, verifyIdentity } from '../../../packages/remote/src/index.js';
import type { LinkState, LinkStore } from './linkStore.js';

export type ListedPc = LinkState['added'][number];

const addText = (id: string, pc: Omit<AddedPc, 'key' | 'signature'>) =>
  `droidex-link:add:1|${JSON.stringify([id, pc.name, pc.kind, pc.addedAt, pc.addedBy, pc.removerOf ?? null])}`;
const removeText = (pc: Omit<RemovedPc, 'signature'>) =>
  `droidex-link:remove:1|${JSON.stringify([pc.id, pc.removedAt, pc.removedBy])}`;

const isListed = (state: LinkState, id: string) => state.added.some((pc) => pc.id === id);
const removalOf = (state: LinkState, id: string) => state.removed.find((pc) => pc.id === id);
/** Whether entries signed by this PC count: its own, and those of computers on its list. */
const mayVouch = (state: LinkState, id: string) =>
  id === state.ownId || state.added.some((pc) => pc.id === id && pc.kind === 'computer');

/**
 * The PCs linked with this one. An entry counts only while this PC or a listed
 * computer vouches for it with a signature, and a removed key never comes back.
 */
export class PcList {
  /** Called after PCs were added or removed, here or by another computer. */
  onChange: () => void = () => undefined;

  constructor(private readonly store: LinkStore) {}

  get pcs(): readonly ListedPc[] {
    return this.store.state.added;
  }
  get(id: string): ListedPc | undefined {
    return this.pcs.find((pc) => pc.id === id);
  }
  removal(id: string): RemovedPc | undefined {
    return removalOf(this.store.state, id);
  }
  mayControl(id: string): boolean {
    return this.get(id)?.kind === 'computer' && !this.store.state.mayNotControl.includes(id);
  }

  async setMayControl(id: string, allowed: boolean): Promise<void> {
    await this.store.change((draft) => {
      if (draft.added.find((pc) => pc.id === id)?.kind !== 'computer')
        throw new Error('Only a computer on the list can control this one. A worker never can.');
      draft.mayNotControl = draft.mayNotControl.filter((item) => item !== id);
      if (!allowed) draft.mayNotControl.push(id);
    });
  }

  async add(pc: Pick<AddedPc, 'key' | 'name' | 'kind'>): Promise<void> {
    const id = await fingerprint(pc.key);
    await this.edit(async (draft) => {
      if (draft.kind !== 'computer') throw new Error('Only a computer can add PCs.');
      if (removalOf(draft, id)) throw new Error('This PC was removed. It has to join again.');
      if (isListed(draft, id)) return;
      const name = freeName(pc.name, draft);
      draft.added.push(await this.signAdded({ ...pc, id, name, addedAt: Date.now() }));
    });
  }

  /** Joins the list of the computer that made the link, as the kind it chose. */
  async joinAs(ownId: string, kind: PcKind, inviter: Pick<AddedPc, 'key' | 'name'>): Promise<void> {
    const id = await fingerprint(inviter.key);
    await this.edit(async (draft) => {
      // Waiting for Allow takes a while, in which the user may have changed this PC.
      if (draft.ownId !== ownId || draft.added.length > 0 || removalOf(draft, id))
        throw new Error('This PC was linked or reset while it waited. Join with a new link.');
      const entry = { ...inviter, id, kind: 'computer' as const, addedAt: Date.now() };
      draft.kind = kind;
      draft.added = [await this.signAdded(entry)];
    });
  }

  /** Returns the names of PCs that stay although the removed one had added them. */
  async remove(id: string): Promise<string[]> {
    const kept: string[] = [];
    await this.edit(async (draft) => {
      if (draft.kind !== 'computer') throw new Error('Only a computer can remove PCs.');
      if (!isListed(draft, id)) throw new Error('This PC is not on the list.');
      for (const [index, pc] of draft.added.entries()) {
        if (pc.addedBy !== id) continue;
        draft.added[index] = await this.signAdded({ ...pc, removerOf: undefined });
        kept.push(pc.name);
      }
      await this.applyRemoval(draft, await this.signRemoved(id, Date.now()));
    });
    return kept;
  }

  /** What another PC needs to know. A worker only hears about computers. */
  signedListFor(kind: PcKind): SignedList {
    const { added, removed, ownEntry } = this.store.state;
    const shared = added.filter((pc) => kind === 'computer' || pc.kind === 'computer');
    return { added: ownEntry ? [...shared, ownEntry] : shared, removed };
  }

  /** Takes over what another computer knows, as far as a computer still on the list signed it. */
  async merge(list: SignedList): Promise<void> {
    const { added, removed } = await this.verified(list);
    await this.edit(async (draft) => {
      // One entry can make the next one count, in any order, so go on until nothing changes.
      for (let changed = true; changed; ) {
        changed = false;
        for (const entry of removed) {
          if (removalOf(draft, entry.id) || !mayVouch(draft, entry.removedBy)) continue;
          await this.applyRemoval(draft, entry);
          changed = true;
        }
        for (const pc of added) {
          if (isListed(draft, pc.id) || removalOf(draft, pc.id) || !mayVouch(draft, pc.addedBy))
            continue;
          // Once this PC knows the removal from someone else, an accomplice of the
          // removed PC can't stay by claiming that it was the one who removed it.
          const claimed = pc.removerOf && removalOf(draft, pc.removerOf);
          if (claimed && claimed.removedBy !== pc.id) continue;
          if (pc.id !== draft.ownId) draft.added.push(pc);
          else if (draft.ownEntry && mayVouch(draft, draft.ownEntry.addedBy)) continue;
          else draft.ownEntry = pc;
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

  private async applyRemoval(draft: LinkState, entry: RemovedPc): Promise<void> {
    const remover = draft.added.find((pc) => pc.id === entry.removedBy);
    draft.removed.push(entry);
    draft.mayNotControl = draft.mayNotControl.filter((id) => id !== entry.id);
    draft.added = draft.added.filter((pc) => pc.id !== entry.id);
    for (let count = -1; count !== draft.added.length; ) {
      count = draft.added.length;
      draft.added = draft.added.filter((pc) => pc === remover || mayVouch(draft, pc.addedBy));
    }
    // The remover may itself have been added by the PC it removes. It was trusted
    // until now, so this PC vouches for it from here on.
    if (remover && !mayVouch(draft, remover.addedBy))
      Object.assign(remover, await this.signAdded({ ...remover, removerOf: entry.id }));
    // What a removed computer had removed stays removed, now in this PC's name.
    for (const [index, old] of draft.removed.entries())
      if (!mayVouch(draft, old.removedBy))
        draft.removed[index] = await this.signRemoved(old.id, old.removedAt);
  }

  private async signAdded(pc: Omit<ListedPc, 'addedBy' | 'signature'>): Promise<ListedPc> {
    const entry = { ...pc, addedBy: this.store.identity.id };
    return { ...entry, signature: await this.sign(addText(pc.id, entry)) };
  }
  private async signRemoved(id: string, removedAt: number): Promise<RemovedPc> {
    const entry = { id, removedAt, removedBy: this.store.identity.id };
    return { ...entry, signature: await this.sign(removeText(entry)) };
  }
  private sign(text: string): Promise<string> {
    return signIdentity(this.store.identity.privateKey, text);
  }

  /** The entries with a true signature of the PC they name. Whether that one counts is still open. */
  private async verified(list: SignedList): Promise<{ added: ListedPc[]; removed: RemovedPc[] }> {
    const added = await Promise.all(
      list.added.map(async (pc) => ({ ...pc, id: await fingerprint(pc.key) })),
    );
    const { id, publicKey } = this.store.identity;
    const keys = new Map([...added, ...this.pcs].map((pc) => [pc.id, pc.key]));
    keys.set(id, publicKey);
    const isSigned = async (by: string, text: string, signature: string) => {
      const key = keys.get(by);
      // A malformed key or signature throws, which is as good as a wrong one.
      return key ? verifyIdentity(key, text, signature).catch(() => false) : false;
    };
    const filter = async <T>(items: T[], test: (item: T) => Promise<boolean>) => {
      const results = await Promise.all(items.map(test));
      return items.filter((_, index) => results[index]);
    };
    return {
      added: await filter(added, (pc) => isSigned(pc.addedBy, addText(pc.id, pc), pc.signature)),
      removed: await filter(list.removed, (pc) =>
        isSigned(pc.removedBy, removeText(pc), pc.signature),
      ),
    };
  }
}

/** `name`, or `name 2` and so on when another PC already has it. */
function freeName(name: string, state: LinkState): string {
  const taken = new Set(state.added.map((pc) => pc.name.toLowerCase()));
  let free = name;
  for (let number = 2; taken.has(free.toLowerCase()); number++) free = `${name} ${String(number)}`;
  return free;
}
