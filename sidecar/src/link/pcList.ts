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
  return `droidex-link:add:1|${entry.id}|${entry.address}|${entry.kind}|${entry.name}|${entry.addedAt}|${entry.addedBy}|P-256:${entry.key.x}:${entry.key.y}`;
}

export function removeEntryProof(entry: Omit<PcRemoveEntry, 'signature'>): string {
  return `droidex-link:remove:1|${entry.targetId}|${entry.removedAt}|${entry.removedBy}`;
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

export class PcList {
  readonly identity: Identity;
  readonly me: PcInfo;
  private readonly privateKeyJwk: JsonWebKey;
  private readonly storage: PcListStorage;
  private adds: PcAddEntry[] = [];
  private removes: PcRemoveEntry[] = [];
  private mayControlMap: Record<string, boolean> = {};
  private remoteMayControlMap: Record<string, boolean> = {};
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
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.privateKey)) {
        throw new Error('Saved PC list data is corrupted.');
      }
      privateKeyJwk = parsed.privateKey as JsonWebKey;
      stored = {
        version: 1,
        privateKey: privateKeyJwk,
        name: typeof parsed.name === 'string' ? parsePcName(parsed.name) : cleanName,
        kind: parsed.kind === 'worker' ? 'worker' : 'computer',
        adds: Array.isArray(parsed.adds) ? parsed.adds.map(parsePcAddEntry) : [],
        removes: Array.isArray(parsed.removes) ? parsed.removes.map(parsePcRemoveEntry) : [],
        mayControl: isRecord(parsed.mayControl)
          ? Object.fromEntries(
              Object.entries(parsed.mayControl).filter(([, v]) => typeof v === 'boolean'),
            ) as Record<string, boolean>
          : {},
        remoteMayControl: isRecord(parsed.remoteMayControl)
          ? Object.fromEntries(
              Object.entries(parsed.remoteMayControl).filter(([, v]) => typeof v === 'boolean'),
            ) as Record<string, boolean>
          : {},
        anchorIds: Array.isArray(parsed.anchorIds)
          ? parsed.anchorIds.filter((x): x is string => typeof x === 'string')
          : [],
        pendingInviter: parsed.pendingInviter ? parsePcInfo(parsed.pendingInviter) : undefined,
      };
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
      list.mayControlMap = stored.mayControl;
      list.remoteMayControlMap = stored.remoteMayControl;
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
    return this.mayControlMap[fromId] ?? true;
  }

  remoteMayControl(targetId: string): boolean {
    const peer = this.activeById.get(targetId);
    if (!peer) return false;
    if (peer.kind === 'worker') return true;
    return this.remoteMayControlMap[targetId] ?? true;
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
    if (this.mayControlMap[targetId] === enabled) return;
    this.mayControlMap[targetId] = enabled;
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
    delete this.mayControlMap[targetId];
    delete this.remoteMayControlMap[targetId];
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

  private async mergeEntries(
    remote: SignedPcList,
    fromId: string,
    peerMayControl?: boolean,
  ): Promise<boolean> {
    let changed = false;
    if (peerMayControl !== undefined && this.remoteMayControlMap[fromId] !== peerMayControl) {
      this.remoteMayControlMap[fromId] = peerMayControl;
      changed = true;
    }

    const candidateAdds = [...this.adds, ...remote.adds];
    const keysById = new Map<string, PublicJwk>([[this.me.id, this.me.key]]);
    for (const add of candidateAdds) {
      if (await verifyKeyMatchesInfo(add)) {
        keysById.set(add.id, add.key);
      }
    }

    for (const add of remote.adds) {
      if (this.adds.length + this.removes.length >= LINK_MAX_LIST_ENTRIES) break;
      if (!(await verifyKeyMatchesInfo(add))) continue;
      const signerKey = keysById.get(add.addedBy);
      if (!signerKey) continue;
      const ok = await verifyIdentity(signerKey, addEntryProof(add), add.signature).catch(
        () => false,
      );
      if (!ok) continue;
      if (this.upsertAdd(add)) changed = true;
    }

    for (const rem of remote.removes) {
      if (this.adds.length + this.removes.length >= LINK_MAX_LIST_ENTRIES) break;
      const signerKey = keysById.get(rem.removedBy);
      if (!signerKey) continue;
      const ok = await verifyIdentity(signerKey, removeEntryProof(rem), rem.signature).catch(
        () => false,
      );
      if (!ok) continue;
      if (this.upsertRemove(rem)) changed = true;
    }

    await this.recompute();
    if (changed) await this.persist();
    return changed;
  }

  private async recompute(): Promise<void> {
    const keysById = new Map<string, PublicJwk>([[this.me.id, this.me.key]]);
    const validAdds: PcAddEntry[] = [];
    for (const add of this.adds) {
      if (await verifyKeyMatchesInfo(add)) {
        keysById.set(add.id, add.key);
        validAdds.push(add);
      }
    }

    const verifiedAdds: PcAddEntry[] = [];
    for (const add of validAdds) {
      const signerKey = keysById.get(add.addedBy);
      if (!signerKey) continue;
      if (await verifyIdentity(signerKey, addEntryProof(add), add.signature).catch(() => false)) {
        verifiedAdds.push(add);
      }
    }

    const verifiedRemoves: PcRemoveEntry[] = [];
    for (const rem of this.removes) {
      const signerKey = keysById.get(rem.removedBy);
      if (!signerKey) continue;
      if (await verifyIdentity(signerKey, removeEntryProof(rem), rem.signature).catch(() => false)) {
        verifiedRemoves.push(rem);
      }
    }

    const removed = new Set<string>();
    if (this.me.kind === 'computer') {
      for (const rem of verifiedRemoves) {
        if (rem.removedBy === this.me.id && rem.targetId !== this.me.id) {
          removed.add(rem.targetId);
        }
      }
    }

    let trusted = new Set<string>();
    for (;;) {
      trusted = new Set<string>(
        this.me.kind === 'computer'
          ? [this.me.id]
          : [...this.anchorIds].filter((id) => !removed.has(id)),
      );
      let grew = true;
      while (grew) {
        grew = false;
        for (const add of verifiedAdds) {
          if (
            add.kind === 'computer' &&
            !removed.has(add.id) &&
            trusted.has(add.addedBy) &&
            !trusted.has(add.id)
          ) {
            trusted.add(add.id);
            grew = true;
          }
        }
      }

      let foundRemoval = false;
      for (const rem of verifiedRemoves) {
        if (trusted.has(rem.removedBy) && rem.targetId !== this.me.id && !removed.has(rem.targetId)) {
          removed.add(rem.targetId);
          foundRemoval = true;
        }
      }
      if (!foundRemoval) break;
    }

    const active = new Map<string, PcInfo>();
    if (this.me.kind === 'computer') active.set(this.me.id, this.me);
    for (const add of verifiedAdds) {
      if (removed.has(add.id)) continue;
      if (this.me.kind === 'worker' && add.kind !== 'computer') continue;
      const isTrustedAdd =
        trusted.has(add.addedBy) || (this.me.kind === 'worker' && this.anchorIds.has(add.id));
      if (!isTrustedAdd) continue;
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
    // Prune entries that are no longer signed by any trusted computer (except worker anchors).
    this.adds = verifiedAdds.filter(
      (a) => trusted.has(a.addedBy) || (this.me.kind === 'worker' && this.anchorIds.has(a.id)),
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
      mayControl: this.mayControlMap,
      remoteMayControl: this.remoteMayControlMap,
      anchorIds: [...this.anchorIds],
      ...(this.pendingInviterValue ? { pendingInviter: this.pendingInviterValue } : {}),
    };
    await this.storage.save(JSON.stringify(state));
  }
}
