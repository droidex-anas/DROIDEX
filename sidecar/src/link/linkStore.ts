import { z } from 'zod';
import {
  addedPcSchema,
  MAX_LIST_ADDED,
  MAX_LIST_REMOVED,
  pcIdSchema,
  pcKeySchema,
  pcKindSchema,
  removedPcSchema,
} from '@droidex/protocol/wire';
import type { AddedPc } from '@droidex/protocol/wire';
import { fingerprint } from '../../../packages/remote/src/index.js';
import { importIdentity, privateKeySchema } from '../remote/hostState.js';

/**
 * Where a PC keeps its link data. The key and the list go to different places.
 *
 * Whoever reads the key can act as this PC on all others, so the caller guarantees:
 * - on a computer, `saveKey` writes to the system keychain and throws while it is locked;
 * - on a worker, it writes a file with mode 0600 in a folder with mode 0700, to a
 *   temporary file that is then renamed;
 * - `loadKey` returns null only if no key was ever saved. If it can't be read now, it throws.
 *
 * The list holds names and public keys, and no secret.
 */
export interface LinkStorage {
  loadKey: () => Promise<string | null>;
  saveKey: (secret: string) => Promise<void>;
  loadList: () => Promise<string | null>;
  saveList: (text: string) => Promise<void>;
}

const stateSchema = z.object({
  /** The PC this list belongs to. With another key it means nothing. */
  ownId: pcIdSchema,
  kind: pcKindSchema,
  /** The relay keeps this PC's address for its key. */
  claimed: z.boolean(),
  added: z.array(addedPcSchema.extend({ id: pcIdSchema })).max(MAX_LIST_ADDED),
  removed: z.array(removedPcSchema).max(MAX_LIST_REMOVED),
  /** How another computer vouches for this PC, for those that don't know it. */
  ownEntry: addedPcSchema.optional(),
  /** Computers that may not control this one. */
  mayNotControl: z.array(pcIdSchema).max(MAX_LIST_ADDED),
  /** Computers explicitly turned on here even though an ancestor is off. */
  mayControlAllowed: z.array(pcIdSchema).max(MAX_LIST_ADDED).optional(),
});
export type LinkState = z.infer<typeof stateSchema>;

interface OwnKey {
  privateKey: CryptoKey;
  publicKey: AddedPc['key'];
  id: string;
}

const emptyState = (ownId: string): LinkState => ({
  ownId,
  kind: 'computer',
  claimed: false,
  added: [],
  removed: [],
  mayNotControl: [],
});

/** Where the relay finds the PC with this fingerprint. Only its key can claim the address. */
export function pcAddress(id: string): string {
  return `pc-${Buffer.from(id, 'base64url').toString('hex').slice(0, 26)}`;
}

/** This PC's key and what it knows about linked PCs. The only user of its storage. */
export class LinkStore {
  private changes: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly storage: LinkStorage,
    private own: OwnKey,
    private current: LinkState,
    /** The key as text, until it is saved. */
    private unsavedKey: string | null,
  ) {}

  static async open(storage: LinkStorage): Promise<LinkStore> {
    const saved = await storage.loadKey();
    const secret = saved ?? (await createKey());
    const own = await readKey(secret);
    const list = await storage.loadList();
    const state = list ? stateSchema.parse(JSON.parse(list)) : emptyState(own.id);
    const current = state.ownId === own.id ? state : emptyState(own.id);
    return new LinkStore(storage, own, current, saved ? null : secret);
  }

  get state(): Readonly<LinkState> {
    return this.current;
  }
  get identity(): Readonly<OwnKey> {
    return this.own;
  }

  /** Runs one change at a time on a copy, which counts once it is saved. */
  change(edit: (draft: LinkState) => Promise<void> | void): Promise<void> {
    return this.inTurn(async () => {
      const draft = structuredClone(this.current);
      await edit(draft);
      const text = JSON.stringify(draft);
      if (text === JSON.stringify(this.current)) return;
      if (this.unsavedKey) await this.storage.saveKey(this.unsavedKey);
      this.unsavedKey = null;
      await this.storage.saveList(text);
      this.current = draft;
    });
  }

  /** Forgets every PC and makes a new key, since a removed one can never be used again. */
  startOver(): Promise<void> {
    return this.inTurn(async () => {
      const secret = await createKey();
      const own = await readKey(secret);
      // The saved list names the old key, so it means nothing from here on.
      await this.storage.saveKey(secret);
      this.unsavedKey = null;
      this.own = own;
      this.current = emptyState(own.id);
    });
  }

  private inTurn(run: () => Promise<void>): Promise<void> {
    const done = this.changes.then(run);
    this.changes = done.catch(() => undefined);
    return done;
  }
}

async function createKey(): Promise<string> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const keys = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  return JSON.stringify(await crypto.subtle.exportKey('jwk', keys.privateKey));
}

async function readKey(secret: string): Promise<OwnKey> {
  try {
    const identity = await importIdentity(privateKeySchema.parse(JSON.parse(secret)));
    const publicKey = pcKeySchema.parse(identity.publicKey);
    return { privateKey: identity.privateKey, publicKey, id: await fingerprint(publicKey) };
  } catch {
    // The cause could quote the key.
    throw new Error('The link key of this PC is damaged. Delete it and join again.');
  }
}
