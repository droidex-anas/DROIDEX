import {
  LINK_MAX_LIST_ENTRIES,
  parsePcAddEntry,
  parsePcInfo,
  parsePcName,
  parsePcRemoveEntry,
  parsePublicJwk,
  type PcAddEntry,
  type PcInfo,
  type PcKind,
  type PcRemoveEntry,
  type PublicJwk,
  type SignedPcList,
} from '../../../packages/protocol/src/link.js';
import {
  fingerprint,
  isRecord,
  signIdentity,
  verifyIdentity,
  type Identity,
} from '../../../packages/remote/src/index.js';
import { importIdentity } from '../remote/hostState.js';

export interface PcListStorage {
  load: () => Promise<string | null>;
  save: (data: string) => Promise<void>;
}

interface StoredState {
  version: 1;
  privateKey: JsonWebKey;
  name: string;
  kind: PcKind;
  adds: PcAddEntry[];
  removes: PcRemoveEntry[];
  mayControl: Record<string, boolean>;
  remoteMayControl: Record<string, boolean>;
  anchorIds: string[];
  pendingInviter?: PcInfo;
}

export async function pcAddressFromKey(key: JsonWebKey): Promise<string> {
  const id = await fingerprint(key);
  return `pc-${Buffer.from(id, 'base64url').toString('hex').slice(0, 26)}`;
}

export function addEntryProof(entry: Omit<PcAddEntry, 'signature'>): string {
  return `droidex-link:add:1|${entry.id}|${entry.address}|${entry.kind}|${entry.name}|${String(entry.addedAt)}|${entry.addedBy}|P-256:${entry.key.x}:${entry.key.y}`;
}

export function removeEntryProof(entry: Omit<PcRemoveEntry, 'signature'>): string {
  return `droidex-link:remove:1|${entry.targetId}|${String(entry.removedAt)}|${entry.removedBy}`;
}

function parseBoolRecord(value: unknown): Record<string, boolean> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => typeof v === 'boolean'),
  ) as Record<string, boolean>;
}

function parseStoredState(raw: string, fallbackName: string): StoredState {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.privateKey)) {
    throw new Error('Saved PC list data is corrupted.');
  }
  return {
    version: 1,
    privateKey: parsed.privateKey,
    name: typeof parsed.name === 'string' ? parsePcName(parsed.name) : fallbackName,
    kind: parsed.kind === 'worker' ? 'worker' : 'computer',
    adds: Array.isArray(parsed.adds) ? parsed.adds.map(parsePcAddEntry) : [],
    removes: Array.isArray(parsed.removes) ? parsed.removes.map(parsePcRemoveEntry) : [],
    mayControl: parseBoolRecord(parsed.mayControl),
    remoteMayControl: parseBoolRecord(parsed.remoteMayControl),
    anchorIds: Array.isArray(parsed.anchorIds)
      ? parsed.anchorIds.filter((x): x is string => typeof x === 'string')
      : [],
    pendingInviter: parsed.pendingInviter ? parsePcInfo(parsed.pendingInviter) : undefined,
  };
}

async function verifyKeyMatchesInfo(info: Pick<PcInfo, 'id' | 'key' | 'address'>): Promise<boolean> {
  try {
    const id = await fingerprint(info.key);
    if (id !== info.id) return false;
    return (await pcAddressFromKey(info.key)) === info.address;
  } catch {
    return false;
  }
}

async function collectValidKeys(
  me: PcInfo,
  adds: readonly PcAddEntry[],
): Promise<{ keysById: Map<string, PublicJwk>; validAdds: PcAddEntry[] }> {
  const keysById = new Map<string, PublicJwk>([[me.id, me.key]]);
  const validAdds: PcAddEntry[] = [];
  for (const add of adds) {
    if (await verifyKeyMatchesInfo(add)) {
      keysById.set(add.id, add.key);
      validAdds.push(add);
    }
  }
  return { keysById, validAdds };
}

function expandTrustedComputers(
  seeds: Iterable<string>,
  removed: ReadonlySet<string>,
  adds: readonly PcAddEntry[],
): Set<string> {
  const trusted = new Set<string>();
  for (const id of seeds) if (!removed.has(id)) trusted.add(id);
  let grew = true;
  while (grew) {
    grew = false;
    for (const add of adds) {
      if (add.kind !== 'computer' || removed.has(add.id)) continue;
      if (trusted.has(add.addedBy) && !trusted.has(add.id)) {
        trusted.add(add.id);
        grew = true;
      }
    }
  }
  return trusted;
}

function resolveTrustGraph(
  me: PcInfo,
  anchorIds: ReadonlySet<string>,
  verifiedAdds: readonly PcAddEntry[],
  verifiedRemoves: readonly PcRemoveEntry[],
): { trusted: Set<string>; removed: Set<string> } {
  const removed = new Set<string>();
  const seeds = me.kind === 'computer' ? [me.id] : anchorIds;
  for (;;) {
    const trusted = expandTrustedComputers(seeds, removed, verifiedAdds);
    let foundRemoval = false;
    for (const rem of verifiedRemoves) {
      if (trusted.has(rem.removedBy) && rem.targetId !== me.id && !removed.has(rem.targetId)) {
        removed.add(rem.targetId);
        foundRemoval = true;
      }
    }
    if (!foundRemoval) return { trusted, removed };
  }
}

export class PcList {
  readonly identity: Identity;
  readonly me: PcInfo;
  private readonly privateKeyJwk: JsonWebKey;
  private readonly storage: PcListStorage;
  private adds: PcAddEntry[] = [];
  private removes: PcRemoveEntry[] = [];
  private mayControlMap = new Map<string, boolean>();
  private remoteMayControlMap = new Map<string, boolean>();
  private anchorIds = new Set<string>();
  private pendingInviterValue: PcInfo | undefined;

  private activeById = new Map<string, PcInfo>();
  private trustedComputers = new Set<string>();
  private removedIds = new Set<string>();

  private constructor(
    identity: Identity,
    privateKeyJwk: JsonWebKey,
    me: PcInfo,
    storage: PcListStorage,
  ) {
    this.identity = identity;
    this.privateKeyJwk = privateKeyJwk;
    this.me = me;
    this.storage = storage;
  }

  static async create(options: {
    name: string;
    kind: PcKind;
    load: () => Promise<string | null>;
    save: (data: string) => Promise<void>;
  }): Promise<PcList> {
    const cleanName = parsePcName(options.name);
    const raw = await options.load();
    let privateKeyJwk: JsonWebKey;
    let stored: StoredState | null = null;

    if (raw) {
      stored = parseStoredState(raw, cleanName);
      privateKeyJwk = stored.privateKey;
    } else {
      const generated = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      );
      privateKeyJwk = await crypto.subtle.exportKey('jwk', generated.privateKey);
    }

    const identity = await importIdentity(privateKeyJwk);
    const publicJwk = parsePublicJwk(identity.publicKey);
    const id = await fingerprint(publicJwk);
    const address = await pcAddressFromKey(publicJwk);
    const me: PcInfo = {
      id,
      key: publicJwk,
      name: stored?.name ?? cleanName,
      kind: stored?.kind ?? options.kind,
      address,
    };

    const list = new PcList(identity, privateKeyJwk, me, {
      load: options.load,
      save: options.save,
    });

    if (stored) {
      list.adds = stored.adds;
      list.removes = stored.removes;
      list.mayControlMap = new Map(Object.entries(stored.mayControl));
      list.remoteMayControlMap = new Map(Object.entries(stored.remoteMayControl));
      list.anchorIds = new Set(stored.anchorIds);
      list.pendingInviterValue = stored.pendingInviter;
    }

    if (me.kind === 'computer' && !list.adds.some((a) => a.id === me.id && a.addedBy === me.id)) {
      list.adds.push(await list.signAdd(me));
    }
    await list.recompute();
    if (!stored) await list.persist();
    return list;
  }

  get pendingInviter(): PcInfo | undefined {
    return this.pendingInviterValue;
  }

  async setPendingInviter(info: PcInfo | undefined): Promise<void> {
    if (info && !(await verifyKeyMatchesInfo(info))) {
      throw new Error('Inviter key does not match its id or address.');
    }
    this.pendingInviterValue = info;
    await this.persist();
  }

  getActive(id: string): PcInfo | undefined {
    if (id === this.me.id) return this.me;
    return this.activeById.get(id);
  }

  listPeers(): PcInfo[] {
    return [...this.activeById.values()].filter((pc) => pc.id !== this.me.id);
  }

  findByNameOrId(query: string): PcInfo | undefined {
    const trimmed = query.trim();
    const byId = this.activeById.get(trimmed);
    if (byId && byId.id !== this.me.id) return byId;
    const lower = trimmed.toLowerCase();
    return this.listPeers().find(
      (pc) => pc.name.toLowerCase() === lower || pc.address.toLowerCase() === lower,
    );
  }

  isRemoved(id: string): boolean {
    return this.removedIds.has(id);
  }

  mayControl(fromId: string): boolean {
    const peer = this.activeById.get(fromId);
    if (!peer || peer.kind !== 'computer') return false;
    return this.mayControlMap.get(fromId) ?? true;
  }

  remoteMayControl(targetId: string): boolean {
    const peer = this.activeById.get(targetId);
    if (!peer) return false;
    if (peer.kind === 'worker') return true;
    return this.remoteMayControlMap.get(targetId) ?? true;
  }

  async setMayControl(targetId: string, enabled: boolean): Promise<void> {
    if (this.me.kind !== 'computer') {
      throw new Error('Workers cannot change control settings.');
    }
    const peer = this.activeById.get(targetId);
    if (!peer) throw new Error('That PC is not on your list.');
    if (peer.kind !== 'computer') {
      throw new Error(`${peer.name} is a worker and can never control this computer.`);
    }
    if (this.mayControlMap.get(targetId) === enabled) return;
    this.mayControlMap.set(targetId, enabled);
    await this.persist();
  }

  async addPc(info: PcInfo): Promise<PcAddEntry> {
    if (this.me.kind !== 'computer') {
      throw new Error('Workers cannot add PCs to the list.');
    }
    const clean = parsePcInfo(info);
    if (!(await verifyKeyMatchesInfo(clean))) {
      throw new Error('PC key does not match its id or address.');
    }
    if (this.removedIds.has(clean.id)) {
      throw new Error(`${clean.name} was removed. To add it again, generate a new key on that PC.`);
    }
    const entry = await this.signAdd(clean);
    this.upsertAdd(entry);
    await this.recompute();
    await this.persist();
    return entry;
  }

  async removePc(targetId: string): Promise<PcRemoveEntry> {
    if (this.me.kind !== 'computer') {
      throw new Error('Workers cannot remove PCs from the list.');
    }
    if (targetId === this.me.id) {
      throw new Error('You cannot remove this computer from itself.');
    }
    if (this.removedIds.has(targetId)) {
      const existing = this.removes.find((r) => r.targetId === targetId);
      if (existing) return existing;
    }

    // Snapshot active PCs added by targetId before removing it so we can re-sign what should stay.
    const toResign = this.listPeers().filter(
      (pc) =>
        pc.id !== targetId &&
        this.adds.some((a) => a.id === pc.id && a.addedBy === targetId) &&
        !this.adds.some((a) => a.id === pc.id && a.addedBy === this.me.id),
    );

    const entry = await this.signRemove(targetId);
    this.upsertRemove(entry);
    for (const pc of toResign) {
      this.upsertAdd(await this.signAdd(pc));
    }
    this.mayControlMap.delete(targetId);
    this.remoteMayControlMap.delete(targetId);
    await this.recompute();
    await this.persist();
    return entry;
  }

  exportListFor(recipientKind: PcKind): SignedPcList {
    const validAdds = this.adds.filter(
      (a) =>
        this.trustedComputers.has(a.addedBy) &&
        !this.removedIds.has(a.id) &&
        (recipientKind === 'computer' || a.kind === 'computer'),
    );
    const validRemoves = this.removes.filter((r) => this.trustedComputers.has(r.removedBy));
    return {
      adds: validAdds.map((a) => ({ ...a, key: { ...a.key } })),
      removes: validRemoves.map((r) => ({ ...r })),
    };
  }

  async acceptWelcomeList(inviter: PcInfo, remote: SignedPcList, peerMayControl?: boolean): Promise<void> {
    const cleanInviter = parsePcInfo(inviter);
    if (cleanInviter.kind !== 'computer') {
      throw new Error('Only a computer can invite another PC.');
    }
    if (!(await verifyKeyMatchesInfo(cleanInviter))) {
      throw new Error('Inviter key does not match its id or address.');
    }
    if (this.removedIds.has(cleanInviter.id)) {
      throw new Error(`${cleanInviter.name} was removed and cannot be trusted.`);
    }

    if (this.me.kind === 'computer') {
      this.upsertAdd(await this.signAdd(cleanInviter));
    } else {
      this.anchorIds.add(cleanInviter.id);
    }
    this.pendingInviterValue = undefined;
    await this.mergeEntries(remote, cleanInviter.id, peerMayControl);
  }

  async mergeRemoteList(
    fromId: string,
    remote: SignedPcList,
    peerMayControl?: boolean,
  ): Promise<boolean> {
    const sender = this.activeById.get(fromId);
    if (!sender || sender.kind !== 'computer') {
      throw new Error('Only a trusted computer may sync the list of PCs.');
    }
    return this.mergeEntries(remote, fromId, peerMayControl);
  }

  private async verifyEntry(
    entry: PcAddEntry | PcRemoveEntry,
    keysById: ReadonlyMap<string, PublicJwk>,
  ): Promise<boolean> {
    const signerId = entry.type === 'add' ? entry.addedBy : entry.removedBy;
    const signerKey = keysById.get(signerId);
    if (!signerKey) return false;
    const proof = entry.type === 'add' ? addEntryProof(entry) : removeEntryProof(entry);
    return verifyIdentity(signerKey, proof, entry.signature).catch(() => false);
  }

  private async mergeEntries(
    remote: SignedPcList,
    fromId: string,
    peerMayControl?: boolean,
  ): Promise<boolean> {
    let changed = false;
    if (peerMayControl !== undefined && this.remoteMayControlMap.get(fromId) !== peerMayControl) {
      this.remoteMayControlMap.set(fromId, peerMayControl);
      changed = true;
    }

    const { keysById } = await collectValidKeys(this.me, [...this.adds, ...remote.adds]);
    for (const add of remote.adds) {
      if (this.adds.length + this.removes.length >= LINK_MAX_LIST_ENTRIES) break;
      if ((await verifyKeyMatchesInfo(add)) && (await this.verifyEntry(add, keysById))) {
        if (this.upsertAdd(add)) changed = true;
      }
    }
    for (const rem of remote.removes) {
      if (this.adds.length + this.removes.length >= LINK_MAX_LIST_ENTRIES) break;
      if (await this.verifyEntry(rem, keysById)) {
        if (this.upsertRemove(rem)) changed = true;
      }
    }

    await this.recompute();
    if (changed) await this.persist();
    return changed;
  }

  private async recompute(): Promise<void> {
    const { keysById, validAdds } = await collectValidKeys(this.me, this.adds);
    const verifiedAdds: PcAddEntry[] = [];
    for (const add of validAdds) {
      if (await this.verifyEntry(add, keysById)) verifiedAdds.push(add);
    }
    const verifiedRemoves: PcRemoveEntry[] = [];
    for (const rem of this.removes) {
      if (await this.verifyEntry(rem, keysById)) verifiedRemoves.push(rem);
    }

    const { trusted, removed } = resolveTrustGraph(
      this.me,
      this.anchorIds,
      verifiedAdds,
      verifiedRemoves,
    );
    const isWorker = this.me.kind === 'worker';
    const active = new Map<string, PcInfo>();
    if (!isWorker) active.set(this.me.id, this.me);
    for (const add of verifiedAdds) {
      if (removed.has(add.id) || (isWorker && add.kind !== 'computer')) continue;
      if (!trusted.has(add.addedBy) && !(isWorker && this.anchorIds.has(add.id))) continue;
      active.set(add.id, {
        id: add.id,
        key: add.key,
        name: add.name,
        kind: add.kind,
        address: add.address,
      });
    }

    this.trustedComputers = trusted;
    this.removedIds = removed;
    this.activeById = active;
    this.adds = verifiedAdds.filter(
      (a) => trusted.has(a.addedBy) || (isWorker && this.anchorIds.has(a.id)),
    );
    this.removes = verifiedRemoves.filter((r) => trusted.has(r.removedBy));
  }

  private upsertAdd(entry: PcAddEntry): boolean {
    const idx = this.adds.findIndex((a) => a.id === entry.id && a.addedBy === entry.addedBy);
    if (idx === -1) {
      this.adds.push(entry);
      return true;
    }
    const prev = this.adds[idx];
    if (entry.addedAt > prev.addedAt || (entry.addedAt === prev.addedAt && entry.signature !== prev.signature)) {
      this.adds[idx] = entry;
      return true;
    }
    return false;
  }

  private upsertRemove(entry: PcRemoveEntry): boolean {
    const idx = this.removes.findIndex(
      (r) => r.targetId === entry.targetId && r.removedBy === entry.removedBy,
    );
    if (idx === -1) {
      this.removes.push(entry);
      return true;
    }
    const prev = this.removes[idx];
    if (entry.removedAt < prev.removedAt) {
      this.removes[idx] = entry;
      return true;
    }
    return false;
  }

  private async signAdd(info: PcInfo): Promise<PcAddEntry> {
    const base: Omit<PcAddEntry, 'signature'> = {
      type: 'add',
      id: info.id,
      key: info.key,
      name: info.name,
      kind: info.kind,
      address: info.address,
      addedAt: Date.now(),
      addedBy: this.me.id,
    };
    return {
      ...base,
      signature: await signIdentity(this.identity.privateKey, addEntryProof(base)),
    };
  }

  private async signRemove(targetId: string): Promise<PcRemoveEntry> {
    const base: Omit<PcRemoveEntry, 'signature'> = {
      type: 'remove',
      targetId,
      removedAt: Date.now(),
      removedBy: this.me.id,
    };
    return {
      ...base,
      signature: await signIdentity(this.identity.privateKey, removeEntryProof(base)),
    };
  }

  private async persist(): Promise<void> {
    const state: StoredState = {
      version: 1,
      privateKey: this.privateKeyJwk,
      name: this.me.name,
      kind: this.me.kind,
      adds: this.adds,
      removes: this.removes,
      mayControl: Object.fromEntries(this.mayControlMap),
      remoteMayControl: Object.fromEntries(this.remoteMayControlMap),
      anchorIds: [...this.anchorIds],
      pendingInviter: this.pendingInviterValue,
    };
    await this.storage.save(JSON.stringify(state));
  }
}
