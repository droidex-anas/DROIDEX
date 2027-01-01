import { z } from 'zod';
import * as wire from '@droidex/protocol/wire';
import { fingerprint } from '../../../packages/remote/src/index.js';
import { importIdentity, privateKeySchema } from '../remote/hostState.js';

/** Key goes to keychain (computer) or 0600 file in 0700 dir (worker); list holds no secret. */
export interface LinkStorage {
  loadKey: () => Promise<string | null>;
  saveKey: (secret: string) => Promise<void>;
  loadList: () => Promise<string | null>;
  saveList: (text: string) => Promise<void>;
}

const savedPcSchema = wire.pagePcSchema.extend({ id: wire.pcIdSchema });
export type SavedPc = z.infer<typeof savedPcSchema>;
const parentSchema = savedPcSchema.extend({ kind: z.literal('computer') });

const stateSchema = z.object({
  ownId: wire.pcIdSchema,
  kind: wire.pcKindSchema,
  claimed: z.boolean(),
  isRemoved: z.boolean(),
  parent: parentSchema.nullable(),
  children: z.array(savedPcSchema).max(wire.MAX_CHILDREN),
  pages: z.record(wire.pcIdSchema, z.array(savedPcSchema).max(wire.MAX_PAGE_ENTRIES)),
  off: z.array(wire.pcIdSchema),
});
export type LinkState = z.infer<typeof stateSchema>;
type OwnKey = Awaited<ReturnType<typeof readKey>>;
const empty = (ownId: string): LinkState => ({
  ownId,
  kind: 'computer',
  claimed: false,
  isRemoved: false,
  parent: null,
  children: [],
  pages: {},
  off: [],
});
export const pcAddress = (id: string) =>
  `pc-${Buffer.from(id, 'base64url').toString('hex').slice(0, 26)}`;

export class LinkStore {
  private changes: Promise<unknown> = Promise.resolve();
  private constructor(
    private readonly storage: LinkStorage,
    public identity: Readonly<OwnKey>,
    public state: Readonly<LinkState>,
    private unsavedKey: string | null,
  ) {}
  static async open(storage: LinkStorage): Promise<LinkStore> {
    const saved = await storage.loadKey();
    const { secret, own } = saved ? { secret: saved, own: await readKey(saved) } : await newKey();
    const list = await storage.loadList();
    const parsed = list ? stateSchema.parse(JSON.parse(list)) : null;
    const state = parsed?.ownId === own.id ? parsed : empty(own.id);
    return new LinkStore(storage, own, state, saved ? null : secret);
  }
  change(edit: (draft: LinkState) => Promise<void> | void): Promise<void> {
    return this.inTurn(async () => {
      const draft = structuredClone(this.state);
      await edit(draft);
      const text = JSON.stringify(draft);
      if (text === JSON.stringify(this.state)) return;
      if (this.unsavedKey) {
        await this.storage.saveKey(this.unsavedKey);
        this.unsavedKey = null;
      }
      await this.storage.saveList(text);
      this.state = draft;
    });
  }
  startOver(): Promise<void> {
    return this.inTurn(async () => {
      const { secret, own } = await newKey();
      await this.storage.saveKey(secret);
      this.unsavedKey = null;
      this.identity = own;
      this.state = empty(own.id);
    });
  }
  private inTurn(run: () => Promise<void>): Promise<void> {
    const done = this.changes.then(run);
    this.changes = done.catch(() => undefined);
    return done;
  }
}

async function newKey() {
  const alg = { name: 'ECDSA', namedCurve: 'P-256' };
  const { privateKey } = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']);
  const secret = JSON.stringify(await crypto.subtle.exportKey('jwk', privateKey));
  return { secret, own: await readKey(secret) };
}
async function readKey(secret: string) {
  try {
    const { privateKey, publicKey } = await importIdentity(
      privateKeySchema.parse(JSON.parse(secret)),
    );
    const key = wire.pcKeySchema.parse(publicKey);
    return { privateKey, publicKey: key, id: await fingerprint(key) };
  } catch {
    throw new Error('The link key of this PC is damaged. Delete it and join again.');
  }
}
