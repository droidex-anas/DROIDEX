import { MAX_HEARD_REMOVALS, MAX_OWN_REMOVALS, MAX_PCS } from '@droidex/protocol/wire';
import type { PcKind, SyncList, SyncPc } from '@droidex/protocol/wire';
import { fingerprint } from '../../../packages/remote/src/index.js';
import type { LinkState, LinkStore } from './linkStore.js';

export type ListedPc = LinkState['pcs'][number];
type Removal = SyncList['removals'][number];
type IncomingPc = SyncPc & { id: string };

const removalKey = (r: { pc: string; keep: readonly string[] }) => `${r.pc}:${r.keep.join(',')}`;
const isListed = (s: LinkState, id: string) => s.pcs.some((pc) => pc.id === id);
const isRemoved = (s: LinkState, id: string) => s.removals.some((r) => r.pc === id);
const computerOf = (s: LinkState, id: string) =>
  s.pcs.find((pc) => pc.id === id && pc.kind === 'computer');

function clearRemoved(s: LinkState): void {
  s.isRemoved = true;
  s.pcs = [];
  s.removals = [];
}

function clip(text: string, max: number): string {
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out.trimEnd();
}

function uniqueName(pcs: readonly ListedPc[], wanted: string): string {
  const taken = new Set(pcs.map((pc) => pc.name.toLowerCase()));
  let name = wanted;
  for (let n = 2; taken.has(name.toLowerCase()); n++)
    name = `${clip(wanted, 49 - String(n).length)} ${String(n)}`;
  return name;
}

function takeRemoval(s: LinkState, pc: string, keep: string[], isMine: boolean): boolean {
  const key = removalKey({ pc, keep });
  if (s.removals.some((r) => removalKey(r) === key)) return false;
  if (!isMine && pc === s.ownId) {
    clearRemoved(s);
    return true;
  }
  const limit = isMine ? MAX_OWN_REMOVALS : MAX_HEARD_REMOVALS;
  if (s.removals.filter((r) => r.isMine === isMine).length >= limit) {
    const oldest = s.removals.findIndex((r) => r.isMine === isMine);
    if (oldest >= 0) s.removals.splice(oldest, 1);
  }
  s.removals.push({ pc, keep, isMine });
  const kept = new Set(keep);
  s.pcs = s.pcs.filter((item) => item.id !== pc && (item.isMine || kept.has(item.id)));
  return true;
}

function takePc(s: LinkState, teller: ListedPc, pc: IncomingPc): void {
  if (pc.id === s.ownId || isRemoved(s, pc.id)) return;
  const existing = s.pcs.find((item) => item.id === pc.id);
  if (existing) {
    if (existing.kind === 'worker' && pc.kind === 'computer') {
      existing.kind = 'computer';
      existing.mayControl = teller.mayControl;
    }
    return;
  }
  if (s.pcs.length >= MAX_PCS) return;
  const mayControl = pc.kind === 'computer' && teller.mayControl;
  s.pcs.push({
    ...pc,
    name: uniqueName(s.pcs, pc.name),
    mayControl,
    isMine: false,
    from: teller.id,
  });
}

async function prepare(list: SyncList): Promise<{ pcs: IncomingPc[]; removals: Removal[] }> {
  const pcs = await Promise.all(
    list.pcs.map(async (pc) => ({ ...pc, id: await fingerprint(pc.key) })),
  );
  const removals = list.removals.map((r) => ({ pc: r.pc, keep: [...new Set(r.keep)].sort() }));
  return { pcs, removals };
}

export class PcList {
  onChange: () => void = () => undefined;
  constructor(private readonly store: LinkStore) {}
  get pcs(): readonly ListedPc[] {
    return this.store.state.pcs;
  }
  get isRemoved(): boolean {
    return this.store.state.isRemoved;
  }
  get(id: string): ListedPc | undefined {
    return this.pcs.find((pc) => pc.id === id);
  }
  isRemovedPc(id: string): boolean {
    return isRemoved(this.store.state, id);
  }
  mayControl(id: string): boolean {
    const pc = this.get(id);
    return pc?.kind === 'computer' && pc.mayControl;
  }
  async setMayControl(id: string, allowed: boolean): Promise<void> {
    await this.store.change((draft) => {
      const pc = draft.pcs.find((item) => item.id === id);
      if (pc?.kind !== 'computer')
        throw new Error('Only a computer on the list can control this one. A worker never can.');
      pc.mayControl = allowed;
    });
  }
  async add(pc: SyncPc): Promise<void> {
    const id = await fingerprint(pc.key);
    await this.edit((draft) => {
      if (draft.kind !== 'computer') throw new Error('Only a computer can add PCs.');
      if (draft.isRemoved || isRemoved(draft, id))
        throw new Error('This PC was removed. It has to join again.');
      if (isListed(draft, id)) return;
      if (draft.pcs.length >= MAX_PCS)
        throw new Error('The list of PCs is full. Remove a PC before adding another.');
      const name = uniqueName(draft.pcs, pc.name);
      draft.pcs.push({
        ...pc,
        id,
        name,
        mayControl: pc.kind === 'computer',
        isMine: true,
        from: draft.ownId,
      });
    });
  }
  async joinAs(ownId: string, kind: PcKind, inviter: Pick<SyncPc, 'key' | 'name'>): Promise<void> {
    const id = await fingerprint(inviter.key);
    await this.edit((draft) => {
      if (draft.ownId !== ownId || draft.isRemoved || draft.pcs.length > 0 || isRemoved(draft, id))
        throw new Error('This PC was linked or reset while it waited. Join with a new link.');
      draft.kind = kind;
      draft.pcs = [
        { ...inviter, id, kind: 'computer', mayControl: true, isMine: true, from: ownId },
      ];
    });
  }
  async remove(id: string): Promise<string[]> {
    let kept: string[] = [];
    await this.edit((draft) => {
      if (draft.kind !== 'computer') throw new Error('Only a computer can remove PCs.');
      if (draft.isRemoved || !isListed(draft, id)) throw new Error('This PC is not on the list.');
      const others = draft.pcs.filter((pc) => pc.id !== id);
      kept = others.filter((pc) => pc.from === id).map((pc) => pc.name);
      takeRemoval(draft, id, [draft.ownId, ...others.map((pc) => pc.id)].sort(), true);
    });
    return kept;
  }
  async markRemoved(): Promise<void> {
    await this.edit(clearRemoved);
  }
  listFor(kind: PcKind): SyncList {
    const { pcs, removals } = this.store.state;
    // Send heard removals before own ones so our own stay newest if the other PC's heard list is full.
    const ordered = [...removals.filter((r) => !r.isMine), ...removals.filter((r) => r.isMine)];
    return {
      pcs: pcs
        .filter((pc) => kind === 'computer' || pc.kind === 'computer')
        .map(({ key, name, kind: pcKind }) => ({ key, name, kind: pcKind })),
      removals: ordered.map(({ pc, keep }) => ({ pc, keep })),
    };
  }
  async receiveSync(fromId: string, incoming: SyncList): Promise<SyncList> {
    const { refused } = await this.applySync(fromId, incoming, []);
    if (refused) throw new Error('This PC can no longer sync its list.');
    return this.listFor('computer');
  }
  async takeSyncAnswer(fromId: string, answer: SyncList, sent: SyncList): Promise<boolean> {
    return (await this.applySync(fromId, answer, sent.removals)).hadNewRemoval;
  }
  private async applySync(fromId: string, incoming: SyncList, extra: readonly Removal[]) {
    const { pcs, removals } = await prepare(incoming);
    let refused = true;
    let hadNewRemoval = false;
    await this.edit((draft) => {
      if (draft.isRemoved || !computerOf(draft, fromId)) return;
      for (const r of removals) {
        if (takeRemoval(draft, r.pc, r.keep, false)) hadNewRemoval = true;
        if (r.pc === draft.ownId) return;
      }
      const teller = computerOf(draft, fromId);
      if (!teller) return;
      refused = false;
      const known = new Set([...extra, ...removals].map(removalKey));
      if (draft.removals.every((r) => known.has(removalKey(r))))
        for (const pc of pcs) takePc(draft, teller, pc);
    });
    return { refused, hadNewRemoval };
  }
  private async edit(change: (draft: LinkState) => void): Promise<void> {
    const before = this.store.state;
    await this.store.change(change);
    if (this.store.state !== before) this.onChange();
  }
}
