import { MAX_LIST_ADDED, MAX_LIST_REMOVED, MAX_VIA } from '@droidex/protocol/wire';
import type { AddedPc, PcKind, RemovedPc, SignedList } from '@droidex/protocol/wire';
import { fingerprint, signIdentity, verifyIdentity } from '../../../packages/remote/src/index.js';
import type { LinkState, LinkStore } from './linkStore.js';

export type ListedPc = LinkState['added'][number];

const MAX_ADDED_PER_SIGNER = 32;
const MAX_REMOVED_PER_SIGNER = 200;

const addText = (id: string, pc: Omit<AddedPc, 'key' | 'signature'>) =>
  `droidex-link:add:1|${JSON.stringify([id, pc.name, pc.kind, pc.addedAt, pc.addedBy, pc.via?.length ? pc.via : null])}`;
const removeText = (pc: Omit<RemovedPc, 'signature'>) =>
  `droidex-link:remove:1|${JSON.stringify(
    pc.via?.length
      ? [pc.id, pc.removedAt, pc.removedBy, pc.via]
      : [pc.id, pc.removedAt, pc.removedBy],
  )}`;

const isListed = (state: LinkState, id: string) => state.added.some((pc) => pc.id === id);
const removalOf = (state: LinkState, id: string) => state.removed.find((pc) => pc.id === id);
/** Whether entries signed by this PC count: its own, and those of computers on its list. */
const mayVouch = (state: LinkState, id: string) =>
  id === state.ownId || state.added.some((pc) => pc.id === id && pc.kind === 'computer');

/** All computers `pc` came through in `state`, oldest first (excluding this PC). */
function lineage(state: LinkState, pc: ListedPc): string[] {
  const chain: string[] = [];
  const seen = new Set<string>([pc.id, state.ownId]);
  const walk = (entry: ListedPc) => {
    const parent = state.added.find((p) => p.id === entry.addedBy);
    if (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      walk(parent);
    }
    for (const id of entry.via ?? []) if (id !== state.ownId && !chain.includes(id)) chain.push(id);
    if (entry.addedBy !== state.ownId && !chain.includes(entry.addedBy)) chain.push(entry.addedBy);
  };
  walk(pc);
  return chain;
}

const cameThrough = (state: LinkState, id: string, ancestor: string) => {
  const pc = state.added.find((p) => p.id === id);
  return Boolean(pc && (pc.id === ancestor || lineage(state, pc).includes(ancestor)));
};

/** One rule for merge and after removals: no one in `via` or `addedBy` may be removed, except by `pc` itself. */
function entryCounts(state: LinkState, pc: ListedPc): boolean {
  if (removalOf(state, pc.id) || !mayVouch(state, pc.addedBy)) return false;
  for (const id of [...(pc.via ?? []), pc.addedBy]) {
    const removal = removalOf(state, id);
    if (removal && removal.removedBy !== pc.id) return false;
  }
  return true;
}

/** A removal that came through a removed computer does not count against the PC that removed it. */
function removalCounts(state: LinkState, entry: RemovedPc): boolean {
  if (!mayVouch(state, entry.removedBy)) return false;
  return !(entry.via ?? []).some((id) => {
    const removal = removalOf(state, id);
    return Boolean(removal && (removal.removedBy === entry.id || removal.via?.includes(entry.id)));
  });
}

const removalTainted = (state: LinkState, entry: RemovedPc) =>
  Boolean(entry.via?.includes(entry.id)) ||
  (entry.removedBy !== state.ownId && cameThrough(state, entry.removedBy, entry.id));

function prune(state: LinkState): void {
  for (let count = -1; count !== state.added.length; ) {
    count = state.added.length;
    state.added = state.added.filter((pc) => entryCounts(state, pc));
  }
  if (state.ownEntry && !entryCounts(state, { ...state.ownEntry, id: state.ownId }))
    state.ownEntry = undefined;
}

const removedBucket = (entry: RemovedPc) => `${entry.removedBy}:${entry.via?.length ? 'r' : 'd'}`;

function canAcceptAdded(state: LinkState, pc: ListedPc): boolean {
  if (pc.id === state.ownId) return true;
  if (state.added.length >= MAX_LIST_ADDED) return false;
  if (pc.addedBy === state.ownId) return true;
  return state.added.filter((p) => p.addedBy === pc.addedBy).length < MAX_ADDED_PER_SIGNER;
}

function canAcceptRemoved(state: LinkState, entry: RemovedPc): boolean {
  // Removing a PC currently on the list always gets through.
  if (isListed(state, entry.id)) return true;
  const bucket = removedBucket(entry);
  if (state.removed.filter((r) => removedBucket(r) === bucket).length >= MAX_REMOVED_PER_SIGNER)
    return false;
  return state.removed.length < MAX_LIST_REMOVED;
}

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
    const state = this.store.state;
    const pc = this.get(id);
    if (pc?.kind !== 'computer' || state.mayNotControl.includes(id)) return false;
    if (state.mayControlAllowed?.includes(id)) return true;
    return !lineage(state, pc).some((ancestor) => state.mayNotControl.includes(ancestor));
  }

  async setMayControl(id: string, allowed: boolean): Promise<void> {
    await this.store.change((draft) => {
      const pc = draft.added.find((item) => item.id === id);
      if (pc?.kind !== 'computer')
        throw new Error('Only a computer on the list can control this one. A worker never can.');
      draft.mayNotControl = draft.mayNotControl.filter((item) => item !== id);
      const overrides = (draft.mayControlAllowed ?? []).filter((item) => item !== id);
      if (!allowed) draft.mayNotControl.push(id);
      else if (lineage(draft, pc).some((ancestor) => draft.mayNotControl.includes(ancestor)))
        overrides.push(id);
      draft.mayControlAllowed = overrides.length > 0 ? overrides : undefined;
    });
  }

  async add(pc: Pick<AddedPc, 'key' | 'name' | 'kind'>): Promise<void> {
    const id = await fingerprint(pc.key);
    await this.edit(async (draft) => {
      if (draft.kind !== 'computer') throw new Error('Only a computer can add PCs.');
      if (removalOf(draft, id)) throw new Error('This PC was removed. It has to join again.');
      if (isListed(draft, id)) return;
      if (draft.added.length >= MAX_LIST_ADDED)
        throw new Error('The list of PCs is full. Remove a PC before adding another.');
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
        if (pc.id === id || (pc.addedBy !== id && !pc.via?.includes(id))) continue;
        draft.added[index] = await this.signAdded({ ...pc, via: undefined });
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
        // Removals of listed PCs go first so filled room never blocks kicking out an active PC.
        const ordered = [
          ...removed.filter((entry) => isListed(draft, entry.id)),
          ...removed.filter((entry) => !isListed(draft, entry.id)),
        ];
        for (const entry of ordered) {
          if (!removalCounts(draft, entry)) continue;
          const existing = removalOf(draft, entry.id);
          if (existing) {
            if (!removalTainted(draft, existing) || removalTainted(draft, entry)) continue;
          } else if (!canAcceptRemoved(draft, entry)) continue;
          await this.applyRemoval(draft, entry);
          changed = true;
        }
        for (const pc of added) {
          if (isListed(draft, pc.id) || !entryCounts(draft, pc) || !canAcceptAdded(draft, pc))
            continue;
          if (pc.id !== draft.ownId) draft.added.push(pc);
          else if (draft.ownEntry && entryCounts(draft, { ...draft.ownEntry, id: draft.ownId }))
            continue;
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
    const before: LinkState = { ...draft, added: [...draft.added] };
    const remover = draft.added.find((pc) => pc.id === entry.removedBy);
    const removerVia = remover ? lineage(before, remover) : [];
    const existing = draft.removed.findIndex((pc) => pc.id === entry.id);
    if (existing >= 0) draft.removed[existing] = entry;
    else {
      const bucket = removedBucket(entry);
      if (
        draft.removed.filter((r) => removedBucket(r) === bucket).length >= MAX_REMOVED_PER_SIGNER
      ) {
        const drop = draft.removed.findIndex((r) => removedBucket(r) === bucket);
        if (drop >= 0) draft.removed.splice(drop, 1);
      }
      if (draft.removed.length >= MAX_LIST_REMOVED) draft.removed.shift();
      draft.removed.push(entry);
    }
    if (
      remover &&
      draft.mayNotControl.includes(entry.id) &&
      removerVia.includes(entry.id) &&
      !draft.mayControlAllowed?.includes(remover.id) &&
      !draft.mayNotControl.includes(remover.id)
    )
      draft.mayNotControl.push(remover.id);
    draft.mayNotControl = draft.mayNotControl.filter((id) => id !== entry.id);
    if (draft.mayControlAllowed) {
      const next = draft.mayControlAllowed.filter((id) => id !== entry.id);
      draft.mayControlAllowed = next.length > 0 ? next : undefined;
    }
    draft.added = draft.added.filter((pc) => pc.id !== entry.id);
    for (let count = -1; count !== draft.added.length; ) {
      count = draft.added.length;
      draft.added = draft.added.filter((pc) => pc === remover || entryCounts(draft, pc));
    }
    // The remover may itself have come through the PC it removes. It was trusted
    // until now, so this PC vouches for it with everyone it came through.
    if (remover && !entryCounts(draft, remover)) {
      const via = removerVia.includes(entry.id) ? removerVia : [...removerVia, entry.id];
      if (via.length <= MAX_VIA) Object.assign(remover, await this.signAdded({ ...remover, via }));
    }
    prune(draft);
    // What a removed computer had removed stays removed, carrying through whom it came.
    const nextRemoved: RemovedPc[] = [];
    for (const old of draft.removed) {
      if (mayVouch(draft, old.removedBy)) {
        nextRemoved.push(old);
        continue;
      }
      const signer = before.added.find((p) => p.id === old.removedBy);
      const chain = signer ? [...lineage(before, signer), signer.id] : [old.removedBy];
      const via = [...new Set([...(old.via ?? []), ...chain])].filter((id) => id !== draft.ownId);
      if (via.length <= MAX_VIA)
        nextRemoved.push(await this.signRemoved(old.id, old.removedAt, via));
    }
    // Keep own re-signed removals within this PC's re-signed room.
    const ownResigned = `${draft.ownId}:r`;
    let excess =
      nextRemoved.filter((r) => removedBucket(r) === ownResigned).length - MAX_REMOVED_PER_SIGNER;
    draft.removed = nextRemoved.filter((r) => {
      if (excess > 0 && removedBucket(r) === ownResigned) {
        excess--;
        return false;
      }
      return true;
    });
  }

  private async signAdded(pc: Omit<ListedPc, 'addedBy' | 'signature'>): Promise<ListedPc> {
    const entry = { ...pc, addedBy: this.store.identity.id };
    return { ...entry, signature: await this.sign(addText(pc.id, entry)) };
  }
  private async signRemoved(id: string, removedAt: number, via?: string[]): Promise<RemovedPc> {
    const entry: Omit<RemovedPc, 'signature'> = {
      id,
      removedAt,
      removedBy: this.store.identity.id,
      ...(via?.length ? { via } : {}),
    };
    return { ...entry, signature: await this.sign(removeText(entry)) };
  }
  private sign(text: string): Promise<string> {
    return signIdentity(this.store.identity.privateKey, text);
  }

  /** The entries with a true signature of the PC they name. Whether that one counts is still open. */
  private async verified(list: SignedList): Promise<{ added: ListedPc[]; removed: RemovedPc[] }> {
    const state = this.store.state;
    const knownSigs = new Set([
      ...state.added.map((pc) => pc.signature),
      ...state.removed.map((r) => r.signature),
      ...(state.ownEntry ? [state.ownEntry.signature] : []),
    ]);
    const added = await Promise.all(
      list.added
        .filter((pc) => !knownSigs.has(pc.signature))
        .map(async (pc) => ({ ...pc, id: await fingerprint(pc.key) })),
    );
    const removed = list.removed.filter((r) => !knownSigs.has(r.signature));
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
      removed: await filter(removed, (pc) => isSigned(pc.removedBy, removeText(pc), pc.signature)),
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
