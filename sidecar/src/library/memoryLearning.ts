import type {
  MemoryEntry,
  MemoryLearningRun,
  MemoryLearningState,
  ProviderKind,
} from '@droidex/protocol';
import { basename } from 'node:path';
import type { LearnedChange, LearningMaterial } from './learnedMemories.js';
import { parseJson, type LibraryDatabase } from './libraryDatabase.js';
import type { LibraryMemory } from './LibraryMemory.js';
import { LEARNED, MemorySuggestions, type Said } from './memorySuggestions.js';
import type { TidyModel } from './memoryTidy.js';
import { mentions, opposes, sameMemory } from './memoryWords.js';

const META_KEY = 'memory_learning';
const RUNS_PER_DAY = 20;
/** The harnesses that can answer without opening a chat and saving it. */
const CAN_ANSWER: readonly ProviderKind[] = ['claude', 'codex'];

interface StoredLearning {
  enabled: boolean;
  /** Chats the user typed in since they were last read, and from when on. */
  waiting: Record<string, number>;
  day: string;
  runs: number;
  tokens: number;
  lastRun?: MemoryLearningRun;
}

type Learned = Pick<MemoryLearningRun, 'added' | 'corrected' | 'retired' | 'suggested'>;

const NOTHING: Learned = { added: 0, corrected: 0, retired: 0, suggested: 0 };

const today = (): string => new Date().toLocaleDateString('en-CA');

/**
 * What the learning pass may do and has done. It writes only through
 * LibraryMemory, changes on its own only what an agent wrote, and leaves the
 * user's entries for them to decide.
 */
export class MemoryLearning {
  readonly suggestions: MemorySuggestions;
  private stored?: StoredLearning;
  private running?: AbortController;

  constructor(
    private readonly store: LibraryDatabase,
    private readonly memory: LibraryMemory,
    /** The model the user picked for memory upkeep. */
    private readonly model: () => TidyModel,
    private readonly changed: () => void,
  ) {
    this.suggestions = new MemorySuggestions(store, memory, changed);
  }

  state(): MemoryLearningState {
    const { enabled, lastRun, day, runs, tokens } = this.read();
    const needs = this.needs();
    return {
      enabled,
      ...(needs ? { needs } : {}),
      ...(lastRun ? { lastRun } : {}),
      today: day === today() ? { runs, tokens } : { runs: 0, tokens: 0 },
      runsPerDay: RUNS_PER_DAY,
    };
  }

  /** Turning it off ends a pass that is running and forgets which chats were waiting. */
  configure(enabled: boolean): void {
    if (enabled && this.needs()) throw new Error('Pick a small model for memory upkeep first.');
    if (!enabled) this.interrupt();
    this.write({ ...this.read(), enabled, waiting: {} });
    this.changed();
  }

  /** The model to ask, or undefined while it is off or has none it can ask. */
  get asks(): { provider: ProviderKind; modelId: string } | undefined {
    const { provider, modelId } = this.model();
    if (!this.read().enabled || this.needs() || !provider || !modelId) return undefined;
    return { provider, modelId };
  }

  /** The user typed in a chat, so what is in it from then on is unread. */
  typed(appSessionId: string, since: number): void {
    const stored = this.read();
    if (!stored.enabled || appSessionId in stored.waiting) return;
    this.write({ ...stored, waiting: { ...stored.waiting, [appSessionId]: since } });
  }

  get waiting(): Record<string, number> {
    return this.read().waiting;
  }

  /** These chats were read up to now. */
  caughtUp(appSessionIds: readonly string[]): void {
    const stored = this.read();
    const waiting = Object.fromEntries(
      Object.entries(stored.waiting).filter(([id]) => !appSessionIds.includes(id)),
    );
    this.write({ ...stored, waiting });
  }

  /** Counts one more pass today. Undefined when today's are used up. */
  begin(): AbortSignal | undefined {
    const stored = this.read();
    const isToday = stored.day === today();
    const runs = isToday ? stored.runs : 0;
    if (runs >= RUNS_PER_DAY) return undefined;
    this.write({
      ...stored,
      day: today(),
      runs: runs + 1,
      tokens: isToday ? stored.tokens : 0,
    });
    this.changed();
    this.running = new AbortController();
    return this.running.signal;
  }

  /** An agent started working, or the user turned learning off. */
  interrupt(): void {
    this.running?.abort();
    this.running = undefined;
  }

  finish(outcome: Partial<Learned> & { tokens: number; error?: string }): void {
    this.running = undefined;
    const stored = this.read();
    this.write({
      ...stored,
      tokens: stored.tokens + outcome.tokens,
      lastRun: { at: Date.now(), ...NOTHING, ...outcome },
    });
    this.changed();
  }

  /** What memory holds that bears on chats in this workspace. Nothing personal goes to the model. */
  material(workspaceKey: string | null): Omit<LearningMaterial, 'messages'> {
    const memories = this.memory
      .list('active')
      .filter(
        (entry) =>
          !entry.personal &&
          (entry.scope === 'preference' ||
            (entry.scope === 'workspace' && entry.workspaceKey === (workspaceKey ?? undefined))),
      )
      // The prompt has room for so many, and rules matter most.
      .sort((left, right) => Number(right.kind === 'rule') - Number(left.kind === 'rule'));
    return {
      ...(workspaceKey ? { workspace: basename(workspaceKey) } : {}),
      memories,
      heard: this.suggestions.heard(workspaceKey),
      refused: this.memory.refusals.texts('added', workspaceKey),
    };
  }

  learn(
    changes: readonly LearnedChange[],
    workspaceKey: string | null,
    chatTitle: (appSessionId: string) => string,
  ): Learned {
    const learned = { ...NOTHING };
    for (const change of changes) {
      // Read again each time: an earlier change may have settled a later one.
      const { memories } = this.material(workspaceKey);
      const said = {
        quote: change.quote,
        appSessionId: change.appSessionId,
        chatTitle: chatTitle(change.appSessionId),
      };
      const outcome = this.apply(change, memories, workspaceKey, said);
      if (outcome) learned[outcome] += 1;
    }
    return learned;
  }

  private apply(
    change: LearnedChange,
    memories: readonly MemoryEntry[],
    workspaceKey: string | null,
    said: Said,
  ): keyof Learned | undefined {
    if (change.do === 'correct' || change.do === 'retire') {
      const entry = memories.find(({ id }) => id.startsWith(change.id));
      // The chat's own agent, or the user, may have seen to it already.
      if (!entry || entry.updatedAt > change.saidAt) return undefined;
      return change.do === 'correct'
        ? this.correct(entry, change.text, workspaceKey, said)
        : this.retire(entry, workspaceKey, said);
    }
    if (this.memory.refusals.has('added', change.text, workspaceKey)) return undefined;
    return this.addTo(change.where === 'here' ? workspaceKey : null, change, memories, said);
  }

  private addTo(
    place: string | null,
    change: Extract<LearnedChange, { do: 'add' | 'heard' }>,
    memories: readonly MemoryEntry[],
    said: Said,
  ): keyof Learned | undefined {
    if (change.where === 'here' && place === null) return undefined;
    const { text } = change;
    // A rule for every chat holds here too, but one kept for here does not hold everywhere.
    const nearby = memories.filter((entry) => entry.scope === 'preference' || place !== null);
    if (nearby.some((entry) => sameMemory(entry.text, text))) return undefined;
    if (change.do === 'heard')
      return this.suggestions.hear(text, place, said, change.same ?? undefined)
        ? 'suggested'
        : undefined;
    const scope = place ? 'workspace' : 'preference';
    const opposed = nearby.find(
      (entry) =>
        entry.scope === scope &&
        entry.kind === 'rule' &&
        change.kind === 'rule' &&
        opposes(entry.text, text),
    );
    if (opposed)
      return opposed.updatedAt > change.saidAt
        ? undefined
        : this.correct(opposed, text, place, said);
    const { duplicate } = this.memory.remember({
      scope,
      kind: change.kind,
      text,
      topics: change.topic ? [change.topic] : [],
      workspaceKey: place ?? undefined,
      sourceKind: 'agent',
      sourceLabel: LEARNED,
      sourceSessionId: said.appSessionId,
      sourceQuote: said.quote,
    });
    return duplicate ? undefined : 'added';
  }

  private correct(
    entry: MemoryEntry,
    text: string,
    workspaceKey: string | null,
    said: Said,
  ): keyof Learned | undefined {
    // A small model sometimes files something new under an entry about something else.
    if (!mentions(`${text} ${said.quote}`, entry.text)) return undefined;
    if (this.memory.refusals.has('added', text, workspaceKey)) return undefined;
    if (entry.sourceKind !== 'agent') {
      this.suggestions.offerChange('correct', entry, text, said);
      return 'suggested';
    }
    this.memory.revise({
      id: entry.id,
      text,
      reason: said.quote,
      sourceLabel: LEARNED,
      sourceSessionId: said.appSessionId,
    });
    return 'corrected';
  }

  private retire(
    entry: MemoryEntry,
    workspaceKey: string | null,
    said: Said,
  ): keyof Learned | undefined {
    if (!mentions(said.quote, entry.text)) return undefined;
    if (this.memory.refusals.has('retired', entry.text, workspaceKey)) return undefined;
    if (entry.sourceKind !== 'agent') {
      this.suggestions.offerChange('retire', entry, entry.text, said);
      return 'suggested';
    }
    this.memory.retire(entry.id, { label: LEARNED, reason: said.quote });
    return 'retired';
  }

  private needs(): MemoryLearningState['needs'] {
    const { provider, modelId } = this.model();
    if (!provider || !modelId) return 'model';
    return CAN_ANSWER.includes(provider) ? undefined : 'harness';
  }

  private read(): StoredLearning {
    this.stored ??= parseJson<StoredLearning>(this.store.getMeta(META_KEY) ?? '', {
      enabled: false,
      waiting: {},
      day: '',
      runs: 0,
      tokens: 0,
    });
    return this.stored;
  }

  private write(next: StoredLearning): void {
    this.stored = next;
    this.store.setMeta(META_KEY, JSON.stringify(next));
  }
}
