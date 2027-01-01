import { MAX_LIST_ADDED, MAX_LIST_REMOVED, MAX_VIA } from '@droidex/protocol/wire';
import type { AddedPc, PcKind, RemovedPc, SignedList } from '@droidex/protocol/wire';
import * as remote from '../../../packages/remote/src/index.js';
import type { LinkState, LinkStore } from './linkStore.js';

export type ListedPc = LinkState['added'][number];
const MAX_ADDED_PER_SIGNER = 32;
const MAX_REMOVED_PER_SIGNER = 200;
const addText = (id: string, pc: Omit<AddedPc, 'key' | 'signature'>) =>
  `droidex-link:add:1|${JSON.stringify([id, pc.name, pc.kind, pc.addedAt, pc.addedBy, pc.via?.length ? pc.via : null])}`;
const removeText = (pc: Omit<RemovedPc, 'signature'>) =>
  `droidex-link:remove:1|${JSON.stringify(pc.via?.length ? [pc.id, pc.removedAt, pc.removedBy, pc.via] : [pc.id, pc.removedAt, pc.removedBy])}`;
const isListed = (s: LinkState, id: string) => s.added.some((pc) => pc.id === id);
const removalOf = (s: LinkState, id: string) => s.removed.find((pc) => pc.id === id);
const mayVouch = (s: LinkState, id: string) =>
  id === s.ownId || s.added.some((pc) => pc.id === id && pc.kind === 'computer');
const bucketOf = (r: RemovedPc) => `${r.removedBy}:${r.via?.length ? 'r' : 'd'}`;

function lineage(s: LinkState, pc: ListedPc): string[] {
  const chain: string[] = [];
  const seen = new Set([pc.id, s.ownId]);
  const walk = (entry: ListedPc) => {
    const parent = s.added.find((p) => p.id === entry.addedBy);
    if (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      walk(parent);
    }
    for (const id of [...(entry.via ?? []), entry.addedBy])
      if (id !== s.ownId && !chain.includes(id)) chain.push(id);
  };
  walk(pc);
  return chain;
}
const blockedByAncestor = (s: LinkState, pc: ListedPc) =>
  lineage(s, pc).some((id) => s.mayNotControl.includes(id));
function entryCounts(s: LinkState, pc: ListedPc): boolean {
  if (removalOf(s, pc.id) || !mayVouch(s, pc.addedBy)) return false;
  return ![...(pc.via ?? []), pc.addedBy].some((id) => {
    const r = removalOf(s, id);
    return Boolean(r && r.removedBy !== pc.id);
  });
}
function removalCounts(s: LinkState, entry: RemovedPc): boolean {
  if (!mayVouch(s, entry.removedBy)) return false;
  return !(entry.via ?? []).some((id) => {
    const r = removalOf(s, id);
    return Boolean(r && (r.removedBy === entry.id || r.via?.includes(entry.id)));
  });
}
function removalTainted(s: LinkState, entry: RemovedPc): boolean {
  if (entry.via?.includes(entry.id)) return true;
  const by =
    entry.removedBy !== s.ownId ? s.added.find((p) => p.id === entry.removedBy) : undefined;
  return Boolean(by && (by.id === entry.id || lineage(s, by).includes(entry.id)));
}
function prune(s: LinkState, keep?: ListedPc): void {
  for (let n = -1; n !== s.added.length; ) {
    n = s.added.length;
    s.added = s.added.filter((pc) => pc === keep || entryCounts(s, pc));
  }
  if (!keep && s.ownEntry && !entryCounts(s, { ...s.ownEntry, id: s.ownId }))
    s.ownEntry = undefined;
}
function trimBucket(removed: RemovedPc[], bucket: string, limit: number): RemovedPc[] {
  let excess = removed.filter((r) => bucketOf(r) === bucket).length - limit;
  return removed.filter((r) => (excess > 0 && bucketOf(r) === bucket ? (excess--, false) : true));
}
function shouldApplyRemoval(s: LinkState, entry: RemovedPc, listed: boolean): boolean {
  if (isListed(s, entry.id) !== listed || !removalCounts(s, entry)) return false;
  const existing = removalOf(s, entry.id);
  if (existing) return removalTainted(s, existing) && !removalTainted(s, entry);
  if (listed) return true;
  const b = bucketOf(entry);
  return (
    s.removed.length < MAX_LIST_REMOVED &&
    s.removed.filter((r) => bucketOf(r) === b).length < MAX_REMOVED_PER_SIGNER
  );
}
function tryAcceptAdded(s: LinkState, pc: ListedPc): boolean {
  if (isListed(s, pc.id) || !entryCounts(s, pc)) return false;
  if (pc.id === s.ownId) {
    if (s.ownEntry && entryCounts(s, { ...s.ownEntry, id: s.ownId })) return false;
    s.ownEntry = pc;
    return true;
  }
  const byCount = s.added.filter((p) => p.addedBy === pc.addedBy).length;
  if (
    s.added.length >= MAX_LIST_ADDED ||
    (pc.addedBy !== s.ownId && byCount >= MAX_ADDED_PER_SIGNER)
  )
    return false;
  s.added.push(pc);
  return true;
}
function cleanControl(s: LinkState, id: string, remover: ListedPc | undefined, via: string[]) {
  const carry = remover && s.mayNotControl.includes(id) && via.includes(id);
  if (carry && !s.mayControlAllowed?.includes(remover.id) && !s.mayNotControl.includes(remover.id))
    s.mayNotControl.push(remover.id);
  s.mayNotControl = s.mayNotControl.filter((x) => x !== id);
  const allowed = s.mayControlAllowed?.filter((x) => x !== id);
  s.mayControlAllowed = allowed?.length ? allowed : undefined;
}
async function filterAsync<T>(items: T[], fn: (item: T) => Promise<boolean>): Promise<T[]> {
  const res = await Promise.all(items.map(fn));
  return items.filter((_, i) => res[i]);
}

export class PcList {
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
    const s = this.store.state;
    const pc = this.get(id);
    if (pc?.kind !== 'computer' || s.mayNotControl.includes(id)) return false;
    return Boolean(s.mayControlAllowed?.includes(id)) || !blockedByAncestor(s, pc);
  }
  async setMayControl(id: string, allowed: boolean): Promise<void> {
    await this.store.change((draft) => {
      const pc = draft.added.find((item) => item.id === id);
      if (pc?.kind !== 'computer')
        throw new Error('Only a computer on the list can control this one. A worker never can.');
      draft.mayNotControl = draft.mayNotControl.filter((item) => item !== id);
      const overrides = (draft.mayControlAllowed ?? []).filter((item) => item !== id);
      if (!allowed) draft.mayNotControl.push(id);
      else if (blockedByAncestor(draft, pc)) overrides.push(id);
      draft.mayControlAllowed = overrides.length > 0 ? overrides : undefined;
    });
  }
  async add(pc: Pick<AddedPc, 'key' | 'name' | 'kind'>): Promise<void> {
    const id = await remote.fingerprint(pc.key);
    await this.edit(async (draft) => {
      if (draft.kind !== 'computer') throw new Error('Only a computer can add PCs.');
      if (removalOf(draft, id)) throw new Error('This PC was removed. It has to join again.');
      if (isListed(draft, id)) return;
      if (draft.added.length >= MAX_LIST_ADDED)
        throw new Error('The list of PCs is full. Remove a PC before adding another.');
      const taken = new Set(draft.added.map((p) => p.name.toLowerCase()));
      let name = pc.name;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${pc.name} ${String(n)}`;
      draft.added.push(await this.signAdded({ ...pc, id, name, addedAt: Date.now() }));
    });
  }
  async joinAs(ownId: string, kind: PcKind, inviter: Pick<AddedPc, 'key' | 'name'>): Promise<void> {
    const id = await remote.fingerprint(inviter.key);
    await this.edit(async (draft) => {
      if (draft.ownId !== ownId || draft.added.length > 0 || removalOf(draft, id))
        throw new Error('This PC was linked or reset while it waited. Join with a new link.');
      draft.kind = kind;
      draft.added = [
        await this.signAdded({ ...inviter, id, kind: 'computer', addedAt: Date.now() }),
      ];
    });
  }
  async remove(id: string): Promise<string[]> {
    const kept: string[] = [];
    await this.edit(async (draft) => {
      if (draft.kind !== 'computer') throw new Error('Only a computer can remove PCs.');
      if (!isListed(draft, id)) throw new Error('This PC is not on the list.');
      for (const [i, pc] of draft.added.entries()) {
        if (pc.id === id || (pc.addedBy !== id && !pc.via?.includes(id))) continue;
        draft.added[i] = await this.signAdded({ ...pc, via: undefined });
        kept.push(pc.name);
      }
      await this.applyRemoval(draft, await this.signRemoved(id, Date.now()));
    });
    return kept;
  }
  signedListFor(kind: PcKind): SignedList {
    const { added, removed, ownEntry } = this.store.state;
    const shared = added.filter((pc) => kind === 'computer' || pc.kind === 'computer');
    return { added: ownEntry ? [...shared, ownEntry] : shared, removed };
  }
  async merge(list: SignedList): Promise<void> {
    const { added, removed } = await this.verified(list);
    await this.edit(async (draft) => {
      for (let changed = true; changed; ) {
        changed = false;
        // Listed removals first so filled room never blocks removing an active PC.
        for (const listed of [true, false])
          for (const entry of removed)
            if (shouldApplyRemoval(draft, entry, listed)) {
              await this.applyRemoval(draft, entry);
              changed = true;
            }
        for (const pc of added) if (tryAcceptAdded(draft, pc)) changed = true;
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
    const idx = draft.removed.findIndex((pc) => pc.id === entry.id);
    if (idx >= 0) draft.removed[idx] = entry;
    else {
      draft.removed = trimBucket(draft.removed, bucketOf(entry), MAX_REMOVED_PER_SIGNER - 1);
      if (draft.removed.length >= MAX_LIST_REMOVED) draft.removed.shift();
      draft.removed.push(entry);
    }
    cleanControl(draft, entry.id, remover, removerVia);
    draft.added = draft.added.filter((pc) => pc.id !== entry.id);
    prune(draft, remover);
    if (remover && !entryCounts(draft, remover)) {
      const via = removerVia.includes(entry.id) ? removerVia : [...removerVia, entry.id];
      if (via.length <= MAX_VIA) Object.assign(remover, await this.signAdded({ ...remover, via }));
    }
    prune(draft);
    const next: RemovedPc[] = [];
    for (const old of draft.removed) {
      if (mayVouch(draft, old.removedBy)) next.push(old);
      else {
        const signer = before.added.find((p) => p.id === old.removedBy);
        const chain = signer ? [...lineage(before, signer), signer.id] : [old.removedBy];
        const via = [...new Set([...(old.via ?? []), ...chain])].filter((id) => id !== draft.ownId);
        if (via.length <= MAX_VIA) next.push(await this.signRemoved(old.id, old.removedAt, via));
      }
    }
    draft.removed = trimBucket(next, `${draft.ownId}:r`, MAX_REMOVED_PER_SIGNER);
  }
  private async signAdded(pc: Omit<ListedPc, 'addedBy' | 'signature'>): Promise<ListedPc> {
    const { id, privateKey } = this.store.identity;
    const entry = { ...pc, addedBy: id };
    return { ...entry, signature: await remote.signIdentity(privateKey, addText(pc.id, entry)) };
  }
  private async signRemoved(id: string, removedAt: number, via?: string[]): Promise<RemovedPc> {
    const { id: removedBy, privateKey } = this.store.identity;
    const entry = { id, removedAt, removedBy, ...(via?.length ? { via } : {}) };
    return { ...entry, signature: await remote.signIdentity(privateKey, removeText(entry)) };
  }
  private async verified(list: SignedList): Promise<{ added: ListedPc[]; removed: RemovedPc[] }> {
    const s = this.store.state;
    const known = new Set(
      [...s.added, ...s.removed, ...(s.ownEntry ? [s.ownEntry] : [])].map((x) => x.signature),
    );
    const added = await Promise.all(
      list.added
        .filter((p) => !known.has(p.signature))
        .map(async (p) => ({ ...p, id: await remote.fingerprint(p.key) })),
    );
    const removed = list.removed.filter((r) => !known.has(r.signature));
    const keys = new Map([
      [this.store.identity.id, this.store.identity.publicKey],
      ...[...added, ...this.pcs].map((p) => [p.id, p.key] as const),
    ]);
    const ok = (by: string, text: string, sig: string) => {
      const key = keys.get(by);
      return key
        ? remote.verifyIdentity(key, text, sig).catch(() => false)
        : Promise.resolve(false);
    };
    return {
      added: await filterAsync(added, (p) => ok(p.addedBy, addText(p.id, p), p.signature)),
      removed: await filterAsync(removed, (r) => ok(r.removedBy, removeText(r), r.signature)),
    };
  }
}
