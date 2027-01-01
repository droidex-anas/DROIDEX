import { MAX_CHILDREN } from '@droidex/protocol/wire';
import type { Page, PagePc, PcKey, PcKind } from '@droidex/protocol/wire';
import { fingerprint } from '../../../packages/remote/src/index.js';
import type { LinkState, LinkStore, SavedPc } from './linkStore.js';

export interface ListedPc {
  id: string;
  key: PcKey;
  name: string;
  kind: PcKind;
  mayControl: boolean;
  /** Name of the own computer whose page this PC came from, or null for an own entry. */
  via: string | null;
}

const ownEntriesOf = (s: Readonly<LinkState>): SavedPc[] => [
  ...(s.parent ? [s.parent] : []),
  ...s.children,
];

function clip(text: string, max: number): string {
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out.trimEnd();
}

function uniqueName(taken: Set<string>, wanted: string): string {
  let name = wanted;
  for (let n = 2; taken.has(name.toLowerCase()); n++)
    name = `${clip(wanted, 49 - String(n).length)} ${String(n)}`;
  taken.add(name.toLowerCase());
  return name;
}

const dropPage = (pages: Record<string, SavedPc[]>, id: string): Record<string, SavedPc[]> =>
  Object.fromEntries(Object.entries(pages).filter(([key]) => key !== id));

function pageRank(ownerOn: boolean, kind: PcKind): number {
  if (!ownerOn) return 0;
  return kind === 'computer' ? 2 : 1;
}

// Pick one page per page-only PC so kind and control always come from the same page.
function pageSources(
  state: Readonly<LinkState>,
  own: readonly SavedPc[],
  off: ReadonlySet<string>,
) {
  const ownIds = new Set(own.map((pc) => pc.id));
  const picked = new Map<string, { owner: SavedPc; entry: SavedPc; rank: number }>();
  // Names are given out in this order, so a computer that is off can't take one from the others.
  const computers = own
    .filter((pc) => pc.kind === 'computer')
    .sort((a, b) => Number(off.has(a.id)) - Number(off.has(b.id)));
  for (const owner of computers) {
    const seen = new Set<string>();
    for (const entry of state.pages[owner.id] ?? []) {
      if (entry.id === state.ownId || ownIds.has(entry.id) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const rank = pageRank(!off.has(owner.id), entry.kind);
      const prev = picked.get(entry.id);
      if (!prev || rank > prev.rank) picked.set(entry.id, { owner, entry, rank });
    }
  }
  return picked.values();
}

function derive(state: Readonly<LinkState>): ListedPc[] {
  const off = new Set(state.off);
  const own = ownEntriesOf(state);
  const taken = new Set<string>();
  const ownNames = new Map<string, string>();
  const pcs: ListedPc[] = [];

  for (const pc of own) {
    const name = uniqueName(taken, pc.name);
    ownNames.set(pc.id, name);
    pcs.push({
      id: pc.id,
      key: pc.key,
      name,
      kind: pc.kind,
      mayControl: pc.kind === 'computer' && !off.has(pc.id),
      via: null,
    });
  }

  for (const { owner, entry } of pageSources(state, own, off)) {
    pcs.push({
      id: entry.id,
      key: entry.key,
      name: uniqueName(taken, entry.name),
      kind: entry.kind,
      mayControl: entry.kind === 'computer' && !off.has(owner.id) && !off.has(entry.id),
      via: ownNames.get(owner.id) ?? owner.name,
    });
  }
  return pcs;
}

export class PcList {
  onChange: () => void = () => undefined;
  private cachedState?: Readonly<LinkState>;
  private cachedPcs: readonly ListedPc[] = [];
  constructor(
    private readonly store: LinkStore,
    private readonly onUpdate?: () => void,
  ) {}
  get pcs(): readonly ListedPc[] {
    if (this.cachedState !== this.store.state) {
      this.cachedState = this.store.state;
      this.cachedPcs = derive(this.store.state);
    }
    return this.cachedPcs;
  }
  get kind(): PcKind {
    return this.store.state.kind;
  }
  get isRemoved(): boolean {
    return this.store.state.isRemoved;
  }
  get parent(): SavedPc | null {
    return this.store.state.parent;
  }
  get ownEntries(): readonly SavedPc[] {
    return ownEntriesOf(this.store.state);
  }
  get ownComputers(): readonly SavedPc[] {
    return this.ownEntries.filter((pc) => pc.kind === 'computer');
  }
  get(id: string): ListedPc | undefined {
    return this.pcs.find((pc) => pc.id === id);
  }
  isOwn(id: string): boolean {
    return this.isParent(id) || this.isChild(id);
  }
  isParent(id: string): boolean {
    return this.store.state.parent?.id === id;
  }
  isChild(id: string): boolean {
    return this.store.state.children.some((c) => c.id === id);
  }
  mayControl(id: string): boolean {
    return this.get(id)?.mayControl === true;
  }
  async setMayControl(id: string, allowed: boolean): Promise<void> {
    await this.edit((draft) => {
      const pc = derive(draft).find((item) => item.id === id);
      if (pc?.kind !== 'computer')
        throw new Error('Only a computer on the list can control this one. A worker never can.');
      draft.off = draft.off.filter((item) => item !== id);
      if (!allowed) draft.off.push(id);
      else if (pc.via && !derive(draft).find((item) => item.id === id)?.mayControl)
        throw new Error(`Turn control on for ${pc.via} first. ${pc.name} is linked through it.`);
    });
  }
  async add(pc: PagePc): Promise<void> {
    const id = await fingerprint(pc.key);
    await this.edit((draft) => {
      if (draft.kind !== 'computer') throw new Error('Only a computer can add PCs.');
      if (id === draft.ownId) throw new Error('A PC can’t join itself.');
      if (draft.parent?.id === id)
        throw new Error('This computer is already the parent of this PC.');
      if (draft.children.some((c) => c.id === id)) return;
      if (draft.children.length >= MAX_CHILDREN)
        throw new Error('The list of PCs is full. Remove a PC before adding another.');
      draft.isRemoved = false;
      draft.children.push({ ...pc, id });
    });
  }
  async joinAs(kind: PcKind, inviter: Pick<PagePc, 'key' | 'name'>): Promise<void> {
    const id = await fingerprint(inviter.key);
    await this.edit((draft) => {
      if (draft.parent) throw new Error('This PC already has a parent. Remove it or leave first.');
      if (id === draft.ownId)
        throw new Error('This link was made on this PC. Use it on the one you want to add.');
      if (draft.children.some((c) => c.id === id))
        throw new Error('This PC can’t join one of its own linked PCs.');
      if (kind === 'worker' && draft.children.length > 0)
        throw new Error('This PC has linked PCs of its own, so it can’t join as a worker.');
      draft.kind = kind;
      draft.isRemoved = false;
      draft.parent = { ...inviter, id, kind: 'computer' };
    });
  }
  async remove(id: string): Promise<string[]> {
    let linkedThere: string[] = [];
    await this.edit((draft) => {
      const before = derive(draft);
      const target = before.find((pc) => pc.id === id);
      if (!target) throw new Error('This PC is not on the list.');
      if (target.via !== null) throw new Error(`Remove it on ${target.via}, where you added it.`);
      if (draft.parent?.id === id) draft.parent = null;
      else draft.children = draft.children.filter((c) => c.id !== id);
      draft.pages = dropPage(draft.pages, id);
      const afterIds = new Set(derive(draft).map((pc) => pc.id));
      linkedThere = before
        .filter((pc) => pc.id !== id && !afterIds.has(pc.id))
        .map((pc) => pc.name);
    });
    return linkedThere;
  }
  async thrownOut(parentId: string): Promise<boolean> {
    let removed = false;
    await this.edit((draft) => {
      if (draft.parent?.id !== parentId) return;
      draft.parent = null;
      draft.pages = dropPage(draft.pages, parentId);
      draft.isRemoved = true;
      removed = true;
    });
    return removed;
  }
  pageFor(callerId: string): Page {
    if (this.store.state.kind !== 'computer') throw new Error('A worker has no page.');
    const caller = this.ownEntries.find((pc) => pc.id === callerId);
    if (!caller) throw new Error('Only a directly linked PC may ask for the page.');
    return this.ownEntries
      .filter((pc) => caller.kind === 'computer' || pc.kind === 'computer')
      .map(({ key, name, kind }) => ({ key, name, kind }));
  }
  async savePage(fromId: string, page: Page, isCurrent: () => boolean): Promise<boolean> {
    const hashed = await Promise.all(
      page.map(async (pc) => ({ ...pc, id: await fingerprint(pc.key) })),
    );
    const entries: SavedPc[] = [];
    const seen = new Set<string>();
    for (const pc of hashed) {
      if (seen.has(pc.id)) continue;
      seen.add(pc.id);
      entries.push(pc);
    }
    let saved = false;
    await this.edit((draft) => {
      if (!isCurrent()) return;
      if (!ownEntriesOf(draft).some((pc) => pc.id === fromId && pc.kind === 'computer')) return;
      draft.pages[fromId] = entries;
      saved = true;
    });
    return saved;
  }
  private async edit(change: (draft: LinkState) => void): Promise<void> {
    const before = this.store.state;
    await this.store.change(change);
    if (this.store.state !== before) {
      this.onUpdate?.();
      this.onChange();
    }
  }
}
