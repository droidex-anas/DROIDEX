import type { MemoryEntry, MemoryTidyState, ProviderKind } from '@droidex/protocol';
import type { LibraryDatabase } from './libraryDatabase.js';
import type { LibraryMemory } from './LibraryMemory.js';

/** Marks the chat a tidy-up runs in, so its memory tools are held to tidying. */
export const TIDY_CLIENT_REF_PREFIX = 'library-tidy:';
export const TIDY_SESSION_TITLE = 'Tidy memory';

const SCHEDULED_TIDY_THRESHOLD = 20;
const MAX_TIDY_ENTRIES = 150;
const META_KEY = 'memory_tidy';

interface StoredTidy {
  enabled: boolean;
  provider?: ProviderKind;
  modelId?: string;
  lastRunAt?: number;
  /** The last memory row a tidy-up has covered; later agent-written rows are pending. */
  tidiedThroughRow: number;
}

export interface TidyModel {
  provider?: ProviderKind;
  modelId?: string;
}

export function isTidySession(clientRef: string | undefined): boolean {
  return clientRef?.startsWith(TIDY_CLIENT_REF_PREFIX) === true;
}

/**
 * The opt-in pass in which a model the user chose merges, rewrites and retires
 * what agents wrote to memory. It never reaches entries the user wrote or
 * imported, or personal ones, and every change it makes can be undone.
 */
export class MemoryTidy {
  constructor(
    private readonly store: LibraryDatabase,
    private readonly memory: LibraryMemory,
    private readonly changed: () => void,
    private readonly onCacheInvalidate?: () => void,
    private readonly onRollback?: () => void,
  ) {}

  state(): MemoryTidyState {
    const stored = this.read();
    return {
      enabled: stored.enabled,
      ...(stored.provider ? { provider: stored.provider } : {}),
      ...(stored.modelId ? { modelId: stored.modelId } : {}),
      ...(stored.lastRunAt ? { lastRunAt: stored.lastRunAt } : {}),
      pendingCount: this.pendingCount(stored.tidiedThroughRow),
      threshold: SCHEDULED_TIDY_THRESHOLD,
    };
  }

  /** The model picked for memory upkeep, tidying and learning alike. */
  get model(): TidyModel {
    const { provider, modelId } = this.read();
    return { provider, modelId };
  }

  configure(input: { enabled: boolean } & TidyModel): void {
    const stored = this.read();
    this.write({
      enabled: input.enabled,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(stored.lastRunAt ? { lastRunAt: stored.lastRunAt } : {}),
      tidiedThroughRow: stored.tidiedThroughRow,
    });
    this.changed();
  }

  /** True when the user turned scheduling on and enough new entries have piled up. */
  due(): boolean {
    const stored = this.read();
    return stored.enabled && this.pendingCount(stored.tidiedThroughRow) >= SCHEDULED_TIDY_THRESHOLD;
  }

  /** Starts a tidy-up chat on the configured model and returns how many entries it was given. */
  async run(startSession: (prompt: string, model: TidyModel) => Promise<void>): Promise<number> {
    const entries = this.candidates();
    if (entries.length < 2) {
      throw new Error('There is nothing to tidy yet: agents have written fewer than two memories.');
    }
    const before = this.read();
    // Moved before the chat starts so a change during the launch cannot start a second one.
    this.write({ ...before, lastRunAt: Date.now(), tidiedThroughRow: this.lastRow() });
    this.onCacheInvalidate?.();
    try {
      await startSession(buildTidyPrompt(entries), {
        provider: before.provider,
        modelId: before.modelId,
      });
    } catch (error) {
      this.write(before);
      if (this.onRollback) {
        this.onRollback();
      } else {
        this.onCacheInvalidate?.();
      }
      throw error;
    }
    this.changed();
    return entries.length;
  }

  /** Throws unless a tidy-up may change the entry. */
  requireTidyable(idOrPrefix: string): void {
    const entry = this.memory.find(idOrPrefix);
    if (!entry) throw new Error('Memory entry not found.');
    if (entry.sourceKind !== 'agent' || entry.personal) {
      throw new Error(
        'A tidy-up may only change non-personal memories that agents wrote. Leave this one as it is.',
      );
    }
  }

  /** Counts what the tidy-up itself just wrote as already tidied. */
  noteWrite(): void {
    this.write({ ...this.read(), tidiedThroughRow: this.lastRow() });
  }

  private candidates(): MemoryEntry[] {
    return this.memory
      .list('active')
      .filter((entry) => entry.sourceKind === 'agent' && !entry.personal)
      .slice(0, MAX_TIDY_ENTRIES);
  }

  private pendingCount(afterRow: number): number {
    const row = this.store.db
      .prepare(
        `SELECT COUNT(*) AS count FROM memories
         WHERE status = 'active' AND source_kind = 'agent' AND personal = 0 AND rowid > ?`,
      )
      .get(afterRow) as { count: number };
    return row.count;
  }

  private lastRow(): number {
    const row = this.store.db
      .prepare('SELECT COALESCE(MAX(rowid), 0) AS last FROM memories')
      .get() as { last: number };
    return row.last;
  }

  private read(): StoredTidy {
    const raw = this.store.getMeta(META_KEY);
    return raw ? (JSON.parse(raw) as StoredTidy) : { enabled: false, tidiedThroughRow: 0 };
  }

  private write(next: StoredTidy): void {
    this.store.setMeta(META_KEY, JSON.stringify(next));
  }
}

function buildTidyPrompt(entries: readonly MemoryEntry[]): string {
  return [
    'Tidy the DROIDEX shared memory listed below. These are memories that agents wrote. Use only the `memory_update` and `memory_retire` tools; do not read or change any files.',
    '- Entries that say the same thing: `memory_update` the best one with the merged wording, then `memory_retire` each of the others with the reason "Merged into <id>". Merge only entries of the same scope and place.',
    '- An entry that is vague, wordy, or holds more than one idea: `memory_update` it into one clear sentence of at most 300 characters.',
    '- An entry that is task chatter, plainly out of date, or contradicted by a newer entry: `memory_retire` it and say why.',
    '- When unsure, leave the entry as it is. Never add a fact that is not already in an entry.',
    'The user sees every change and can undo it. Finish with a short summary of what you merged, rewrote and retired.',
    '',
    'Entries, one per line as `id | scope | place | kind | text`:',
    ...entries.map((entry) =>
      [
        entry.id,
        entry.scope,
        entry.workspaceLabel ?? entry.projectTitle ?? 'everywhere',
        entry.kind,
        entry.text,
      ].join(' | '),
    ),
  ].join('\n');
}
