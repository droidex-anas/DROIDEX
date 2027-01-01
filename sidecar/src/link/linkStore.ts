import { z } from 'zod';
import {
  addedPcSchema,
  pcIdSchema,
  pcKeySchema,
  pcKindSchema,
  removedPcSchema,
} from '@droidex/protocol/wire';
import type { AddedPc } from '@droidex/protocol/wire';
import { fingerprint } from '../../../packages/remote/src/index.js';
import { importIdentity, privateKeySchema } from '../remote/hostState.js';

const savedSchema = z
  .object({
    privateKey: privateKeySchema,
    /** The relay keeps this PC's address for its key. */
    claimed: z.boolean(),
    kind: pcKindSchema,
    added: z.array(addedPcSchema.extend({ id: pcIdSchema })),
    removed: z.array(removedPcSchema),
    /** Computers that may not control this one. */
    mayNotControl: z.array(pcIdSchema),
  })
  .strict();
export type LinkState = z.infer<typeof savedSchema>;

/** This PC's key pair and the fingerprint other PCs know it by. */
export interface OwnIdentity {
  privateKey: CryptoKey;
  publicKey: AddedPc['key'];
  id: string;
}

export interface LinkStorage {
  load: () => Promise<string | null>;
  save: (value: string) => Promise<void>;
}

async function emptyState(): Promise<LinkState> {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  return {
    privateKey: privateKeySchema.parse(await crypto.subtle.exportKey('jwk', keys.privateKey)),
    claimed: false,
    kind: 'computer',
    added: [],
    removed: [],
    mayNotControl: [],
  };
}

/** This PC's key and everything it knows about linked PCs. The only writer of its storage. */
export class LinkStore {
  private changes: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly storage: LinkStorage,
    private current: LinkState,
    private own: OwnIdentity,
  ) {}

  static async open(storage: LinkStorage): Promise<LinkStore> {
    const saved = await storage.load();
    const state = saved ? savedSchema.parse(JSON.parse(saved)) : await emptyState();
    return new LinkStore(storage, state, await ownIdentity(state));
  }

  get state(): Readonly<LinkState> {
    return this.current;
  }
  get identity(): OwnIdentity {
    return this.own;
  }
  get id(): string {
    return this.own.id;
  }

  /** Runs one change at a time on a copy, which counts once it is saved. */
  change(edit: (draft: LinkState) => Promise<void> | void): Promise<void> {
    const run = this.changes.then(async () => {
      const draft = structuredClone(this.current);
      await edit(draft);
      const text = JSON.stringify(draft);
      if (text === JSON.stringify(this.current)) return;
      const own = await ownIdentity(draft);
      await this.storage.save(text);
      this.current = draft;
      this.own = own;
    });
    this.changes = run.catch(() => undefined);
    return run;
  }

  /** Forgets every PC and makes a new key. A removed key can never be used again. */
  async startOver(): Promise<void> {
    const fresh = await emptyState();
    await this.change((draft) => {
      Object.assign(draft, fresh);
    });
  }
}

async function ownIdentity(state: LinkState): Promise<OwnIdentity> {
  const { privateKey, publicKey } = await importIdentity(state.privateKey);
  return { privateKey, publicKey: pcKeySchema.parse(publicKey), id: await fingerprint(publicKey) };
}
