import {
  SMALL_MODEL_PROVIDERS,
  type MemoryEntry,
  type MemoryLearningRun,
  type MemoryLearningState,
  type ProviderKind,
} from '@droidex/protocol';
import { basename } from 'node:path';
import type { LearnedChange, LearningMaterial } from './learnedMemories.js';
import { parseJson, type LibraryDatabase } from './libraryDatabase.js';
import type { LibraryMemory } from './LibraryMemory.js';
import { LEARNED, MemorySuggestions, type Said } from './memorySuggestions.js';
import type { TidyModel } from './memoryTidy.js';
import { backedBy, mentions, opposes, reverses, sameMemory } from './memoryWords.js';

const META_KEY = 'memory_learning';
const RUNS_PER_DAY = 20;
/** Of a chat that could not be read yet, only the last prompts are kept. */
const MOST_WAITING = 50;

interface StoredLearning {
  enabled: boolean;
  /** By chat, the prompts typed in it that no pass has read. */
  waiting: Record<string, { since: number; prompts: string[] }>;
  day: string;
  runs: number;
  tokens: number;
  lastRun?: MemoryLearningRun;
}

type NewMemory = Extract<LearnedChange, { do: 'add' | 'heard' }>;
type Learned = Pick<MemoryLearningRun, 'added' | 'corrected' | 'suggested'>;

const NOTHING: Learned = { added: 0, corrected: 0, suggested: 0 };

const today = (): string => new Date().toLocaleDateString('en-CA');

/**
 * What the learning pass may do and has done. It writes only through
 * LibraryMemory. On its own it adds what the user stated and rewords what an
 * agent wrote. Turning an entry around, retiring one and changing what the user
 * wrote wait for their yes, since words alone cannot tell a changed mind from
 * the same rule said another way.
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

  /** Either way a pass that is running ends, and no chat from before is waiting. */
  configure(enabled: boolean): void {
    if (enabled && this.needs()) throw new Error('Pick a small model for memory upkeep first.');
    this.interrupt();
    this.write({ ...this.read(), enabled, waiting: {} });
    this.changed();
  }

  /** The model to ask, or undefined while it is off or has none it can ask. */
  get asks(): { provider: ProviderKind; modelId: string } | undefined {
    const { provider, modelId } = this.model();
    if (!this.read().enabled || this.needs() || !provider || !modelId) return undefined;
    return { provider, modelId };
  }

  /** A prompt the user typed into this chat, by its hash. */
  typed(appSessionId: string, prompt: string, since: number): void {
    const stored = this.read();
    if (!stored.enabled) return;
    const known = stored.waiting[appSessionId] ?? { since, prompts: [] };
    const prompts = [...known.prompts, prompt].slice(-MOST_WAITING);
    this.write({
      ...stored,
      waiting: { ...stored.waiting, [appSessionId]: { since: known.since, prompts } },
    });
  }

  /** The user said no when the chat's agent asked whether to remember their last rule. */
  declined(appSessionId: string): void {
    const { prompts } = this.waiting[appSessionId] ?? { prompts: [] };
    if (prompts.length > 0) this.caughtUp([appSessionId], new Set(prompts.slice(-1)));
  }

  get waiting(): StoredLearning['waiting'] {
    return this.read().waiting;
  }

  /** These chats were read, or only these prompts of them. */
  caughtUp(appSessionIds: readonly string[], read?: ReadonlySet<string>): void {
    const stored = this.read();
    const waiting = Object.fromEntries(
      Object.entries(stored.waiting).flatMap(([id, { since, prompts }]) => {
        if (!appSessionIds.includes(id)) return [[id, { since, prompts }]];
        const left = read ? prompts.filter((prompt) => !read.has(prompt)) : [];
        return left.length > 0 ? [[id, { since, prompts: left }]] : [];
      }),
    );
    this.write({ ...stored, waiting });
  }

  /** Starts a pass. Its signal says when what it read or was told no longer holds. */
  start(): AbortSignal {
    this.interrupt();
    this.running = new AbortController();
    return this.running.signal;
  }

  /** Counts one more question today. False when today's are used up. */
  countRun(): boolean {
    const stored = this.read();
    const isToday = stored.day === today();
    const runs = isToday ? stored.runs : 0;
    if (runs >= RUNS_PER_DAY) return false;
    this.write({
      ...stored,
      day: today(),
      runs: runs + 1,
      tokens: isToday ? stored.tokens : 0,
    });
    this.changed();
    return true;
  }

  /** An agent started working, a setting changed, or the Library is closing. */
  interrupt(): void {
    this.running?.abort();
    this.running = undefined;
  }

  finish(outcome: Partial<Learned> & { tokens: number; error?: string }): void {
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
    if (change.do !== 'retire' && this.isRefused(change, workspaceKey)) return undefined;
    if (change.do === 'correct' || change.do === 'retire') {
      const entry = memories.find(({ id }) => id.startsWith(change.id));
      // The chat's own agent, or the user, may have seen to it already.
      if (!entry || entry.updatedAt > change.saidAt) return undefined;
      if (change.onlyHere && entry.scope === 'preference')
        // What holds everywhere else stays, and this repository gets its own.
        return change.do === 'correct'
          ? this.addTo(
              workspaceKey,
              {
                ...change,
                do: 'add',
                where: 'here',
                kind: entry.kind === 'fact' ? 'fact' : 'rule',
              },
              memories,
              said,
            )
          : undefined;
      return change.do === 'correct'
        ? this.correct(entry, change, workspaceKey, said)
        : this.retire(entry, workspaceKey, said);
    }
    const where = change.onlyHere ? 'here' : change.where;
    const place = where === 'here' ? workspaceKey : null;
    return this.addTo(place, { ...change, where }, memories, said);
  }

  private addTo(
    place: string | null,
    change: NewMemory,
    memories: readonly MemoryEntry[],
    said: Said,
  ): keyof Learned | undefined {
    if (change.where === 'here' && place === null) return undefined;
    const { text } = change;
    // An offer waits for a yes, so it only has to be about what the user said.
    if (!(change.do === 'heard' ? mentions(change.said, text) : backedBy(text, change.said)))
      return undefined;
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
        : this.correct(opposed, change, place, said);
    if (reverses(text, said.quote))
      return this.suggestions.offerNew(text, place, said) ? 'suggested' : undefined;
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
    change: Pick<NewMemory, 'text' | 'quote' | 'said'>,
    workspaceKey: string | null,
    said: Said,
  ): keyof Learned | undefined {
    const { text } = change;
    // A small model sometimes files something new under an entry about something else.
    if (!mentions(change.said, entry.text)) return undefined;
    if (!backedBy(text, `${change.said} ${entry.text}`)) return undefined;
    const isPlain =
      backedBy(text, change.said) && !reverses(text, said.quote) && !reverses(text, entry.text);
    if (entry.sourceKind !== 'agent' || !isPlain) {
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
    if (!mentions(said.quote, entry.text) || sameMemory(entry.text, said.quote)) return undefined;
    if (this.memory.refusals.has('retired', entry.text, workspaceKey)) return undefined;
    this.suggestions.offerChange('retire', entry, entry.text, said);
    return 'suggested';
  }

  // The same instruction does not bring back what the user removed, however it is put this time.
  private isRefused(
    { text, quote }: Pick<NewMemory, 'text' | 'quote'>,
    workspaceKey: string | null,
  ): boolean {
    const { refusals } = this.memory;
    return refusals.has('added', text, workspaceKey) || refusals.has('added', quote, workspaceKey);
  }

  private needs(): MemoryLearningState['needs'] {
    const { provider, modelId } = this.model();
    if (!provider || !modelId) return 'model';
    return SMALL_MODEL_PROVIDERS.some((able) => able === provider) ? undefined : 'harness';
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
