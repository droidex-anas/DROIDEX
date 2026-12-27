import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DesignReference } from '@droidex/protocol';
import { browserDesignReferenceDir } from '../browser/browserPaths.js';
import { formatDesignPrompt, writeDesignPromptPack } from '../browser/designPromptPacks.js';
import type { StoredDesignReference } from '../browser/types.js';

// How many sent references each chat keeps for design_reference, and how
// many all chats keep together, the chat that sent least recently going first.
const SENT_KEPT = 50;
const SENT_KEPT_IN_ALL = 200;

type Kind = DesignReference['kind'];

interface Saving {
  appSessionId: string;
  id: string;
  kind: Kind;
  cancelled: boolean;
}

/** Each chat's marks: those now in its composer, and those its prompts went with. */
export class DesignReferences {
  private readonly live = new Map<string, Map<string, StoredDesignReference>>();
  // Newest last, so the agent can still read a mark its prompt names once the
  // mark is gone or its browser or simulator closed.
  private readonly sent = new Map<string, Map<string, StoredDesignReference>>();
  // Marks whose crop is being written, so one taken away meanwhile is not brought back.
  private readonly saving = new Set<Saving>();
  // Set when the final cleanup begins, so a prompt still being written keeps nothing.
  private shutDown = false;

  constructor(private readonly baseDir?: string) {}

  async add(appSessionId: string, reference: DesignReference): Promise<void> {
    const saving: Saving = {
      appSessionId,
      id: reference.id,
      kind: reference.kind,
      cancelled: false,
    };
    this.saving.add(saving);
    try {
      const stored = await this.snapshot(appSessionId, reference);
      if (saving.cancelled) return;
      const marks = this.live.get(appSessionId) ?? new Map<string, StoredDesignReference>();
      marks.set(stored.id, stored);
      this.live.set(appSessionId, marks);
    } finally {
      this.saving.delete(saving);
    }
  }

  /** Forgets marks the user took away or picked again. */
  remove(appSessionId: string, ids: readonly string[]): void {
    this.drop(appSessionId, ({ id }) => ids.includes(id));
  }

  /** Forgets a chat's marks on its page or its simulator, once that has closed. */
  dropKind(appSessionId: string, kind: Kind): void {
    this.drop(appSessionId, (mark) => mark.kind === kind);
  }

  /** A live mark, or one a prompt of the chat went with. */
  get(appSessionId: string, id: string): StoredDesignReference | undefined {
    return this.live.get(appSessionId)?.get(id) ?? this.sent.get(appSessionId)?.get(id);
  }

  /** The chat's live marks of one kind. */
  list<K extends Kind>(
    appSessionId: string,
    kind: K,
  ): Extract<StoredDesignReference, { kind: K }>[] {
    return [...(this.live.get(appSessionId)?.values() ?? [])].filter(
      (mark): mark is Extract<StoredDesignReference, { kind: K }> => mark.kind === kind,
    );
  }

  async prompt(input: {
    appSessionId: string;
    instruction: string;
    references: readonly DesignReference[];
    /** Frames the instruction as its chat sends text; the pack itself keeps it plain. */
    frame?: (instruction: string) => string;
  }): Promise<string> {
    const { appSessionId } = input;
    const instruction = input.instruction.trim();
    if (!instruction) throw new Error('A prompt about marks cannot be empty.');
    if (input.references.length === 0)
      throw new Error('Mark at least one thing before sending a Design Mode prompt.');
    // Every pick has its own id, so one already here is the same snapshot,
    // unless the prompt has the crop it is still saving. One that has not
    // arrived yet, was taken away since, or was lost with a restart comes with
    // the prompt, which keeps its own copy.
    const references: StoredDesignReference[] = [];
    for (const reference of input.references) {
      const live = this.live.get(appSessionId)?.get(reference.id);
      references.push(
        live && (live.screenshot || !reference.screenshot)
          ? live
          : await this.snapshot(appSessionId, reference),
      );
    }
    const { path } = await writeDesignPromptPack({
      appSessionId,
      instruction,
      references,
      baseDir: this.baseDir,
    });
    this.keepSent(appSessionId, references);
    return formatDesignPrompt(path, input.frame?.(instruction) ?? instruction, references);
  }

  keepSent(appSessionId: string, references: readonly StoredDesignReference[]): void {
    if (this.shutDown) return;
    const kept = this.sent.get(appSessionId) ?? new Map<string, StoredDesignReference>();
    for (const reference of references) {
      kept.delete(reference.id);
      kept.set(reference.id, reference);
    }
    // The prompt just sent keeps all of its own, up to the cap for every chat.
    const limit = Math.min(SENT_KEPT_IN_ALL, Math.max(SENT_KEPT, references.length));
    for (const id of kept.keys()) {
      if (kept.size <= limit) break;
      kept.delete(id);
    }
    // Set again so the chats stay in the order they last sent in.
    this.sent.delete(appSessionId);
    this.sent.set(appSessionId, kept);
    let total = 0;
    for (const marks of this.sent.values()) total += marks.size;
    for (const [chat, marks] of this.sent) {
      if (total <= SENT_KEPT_IN_ALL || chat === appSessionId) break;
      this.sent.delete(chat);
      total -= marks.size;
    }
  }

  /** The final cleanup: no mark is kept, nor any still being saved. */
  close(): void {
    this.shutDown = true;
    for (const saving of this.saving) saving.cancelled = true;
    this.live.clear();
    this.sent.clear();
  }

  private drop(appSessionId: string, gone: (mark: { id: string; kind: Kind }) => boolean): void {
    for (const saving of this.saving)
      if (saving.appSessionId === appSessionId && gone(saving)) saving.cancelled = true;
    const marks = this.live.get(appSessionId);
    if (!marks) return;
    for (const mark of marks.values()) if (gone(mark)) marks.delete(mark.id);
    if (marks.size === 0) this.live.delete(appSessionId);
  }

  // A mark as the agent reads it, with the crop the app took, sensitive fields
  // painted over, saved under a name of its own. One the app could not crop
  // safely has none.
  private async snapshot(
    appSessionId: string,
    reference: DesignReference,
  ): Promise<StoredDesignReference> {
    const { id, screenshot } = reference;
    const anchor = { ...reference.anchor, id };
    if (screenshot && !anchor.screenshotPath) {
      anchor.screenshotPath = await this.saveCrop(appSessionId, screenshot.base64).catch(
        () => undefined,
      );
    }
    const stored = { ...reference, anchor, createdAt: new Date().toISOString() };
    if (stored.kind === 'page' && stored.detail) stored.detail = { ...stored.detail, id };
    return stored;
  }

  private async saveCrop(appSessionId: string, base64: string): Promise<string> {
    const dir = browserDesignReferenceDir(appSessionId, this.baseDir);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `anchor-${randomUUID()}.png`);
    await writeFile(path, Buffer.from(base64, 'base64'));
    return path;
  }
}
