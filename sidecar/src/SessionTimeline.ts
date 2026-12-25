import { createHash } from 'node:crypto';

import {
  attachSessionTurnOutline,
  hydrateHistoricalSession,
  loadSessionHistory,
  loadOpenTranscriptWindow,
  loadSessionTranscriptWindow,
  loadSessionTurnSlice,
  resolveSessionChain,
} from './history.js';
import type {
  QuestionAnswer,
  ChildSessionSummary,
  ProgressEntry,
  ProviderKind,
  ServerEvent,
  SessionRole,
  SessionSummary,
  TimedPullRequestUpdate,
  TranscriptEvent,
  TranscriptTurnOutline,
  TranscriptTurnRange,
} from '@droidex/protocol';
import type { CompactType } from './compaction.js';
import { errMsg } from './errors.js';
import { answerText, type QuestionOutcome } from './providers/interactions.js';
import type { ProviderAgentTranscriptSource } from './providers/session.js';
import { StreamingDeltaCoalescer, streamingEventOwner } from './streamingDeltaCoalescer.js';
import { answeredByOf } from './bot/answeredBy.js';
import { DEFAULT_HISTORY_WINDOW, type TranscriptWindow } from './historyTranscriptWindow.js';
import { userPromptDisplay } from './sessionTranscriptParser.js';
import { hotPathMetrics } from './telemetry/hotPathMetrics.js';

interface TimelineHistory {
  recordEvent(event: TranscriptEvent): void;
}

import { TimelineTranscripts, type TimelineTranscript } from './timelineTranscripts.js';
type TimelineError = Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>;

export interface SessionTimelineLoaders {
  list: typeof loadSessionHistory;
  hydrateMission: typeof hydrateHistoricalSession;
  resolveChain: typeof resolveSessionChain;
  transcriptWindow: typeof loadSessionTranscriptWindow;
  attachTurnOutline?: typeof attachSessionTurnOutline;
  turnSlice?: typeof loadSessionTurnSlice;
  openTranscriptWindow: typeof loadOpenTranscriptWindow;
}

export interface SessionTimelineRegistry {
  resolveSummary(id: string): SessionSummary | undefined;
  getLive(id: string): unknown;
}

export interface SessionTimelineDependencies {
  registry: SessionTimelineRegistry;
  history: TimelineHistory;
  getChildSessions: (appSessionId: string) => ChildSessionSummary[];
  emit: (event: ServerEvent) => void;
  emitError: (error: TimelineError) => void;
  now?: () => number;
  loaders?: SessionTimelineLoaders;
  // Where an open session writes its own file when DROIDEX does not write it
  // (Droid), so a session opened this run can be read before it closes.
  liveSessionFile?: (providerSessionId: string) => string | undefined;
  // An agent's transcript from its harness's own record, for one whose steps
  // never reached the app. Undefined when the app holds them.
  readAgentTranscript?: (
    provider: ProviderKind,
    source: ProviderAgentTranscriptSource,
  ) => Promise<TranscriptEvent[] | undefined>;
  // Streaming deltas buffered longer than this are flushed as one event.
  // 0 disables coalescing (every delta records and emits immediately).
  streamingCoalesceMs?: number;
  // Serialized payload budget for one coalesced run. Crossing it flushes early
  // and starts another run; content is never truncated or dropped.
  streamingCoalesceMaxBytes?: number;
}

interface SessionHistoryPage {
  appSessionId: string;
  childSessionId?: string;
  progress: ProgressEntry[];
  transcripts: TranscriptEvent[];
  childSessions?: ChildSessionSummary[];
  mode: 'replace' | 'prepend' | 'refresh' | 'slice';
  olderCursor?: string;
  turnOutline?: TranscriptTurnOutline[];
  turnRange?: TranscriptTurnRange;
  pullRequestUpdates?: TimedPullRequestUpdate[];
}

// Protocol mirror of src/lib/transcriptStoreMemory.ts. Scroll pages are smaller;
// this ceiling also permits one bounded recent-tail repair after local release.
const MAX_HISTORY_PAGE_EVENTS = 1_600;

// Preserve the existing enumerable `cursor: undefined` loader boundary while
// keeping the extracted module clean under exactOptionalPropertyTypes. Limits
// tune only local disk/bridge page size; they never change provider traffic.
function historyWindowOptions(
  cursor: string | undefined,
  limit: number | undefined,
  role?: SessionRole,
): { cursor?: string; limit?: number; role?: SessionRole } {
  const options: { cursor?: string; limit?: number; role?: SessionRole } = {};
  Object.defineProperty(options, 'cursor', { enumerable: true, value: cursor });
  if (limit !== undefined && Number.isFinite(limit)) {
    options.limit = Math.min(MAX_HISTORY_PAGE_EVENTS, Math.max(1, Math.floor(limit)));
  }
  if (role !== undefined) options.role = role;
  return options;
}

// One page of a record read whole. It only ever grows at the end, so a position
// from the start keeps naming the same event.
function recordWindow(
  events: readonly TranscriptEvent[],
  cursor: string | undefined,
  limit: number | undefined,
): TranscriptWindow {
  const end = Math.min(events.length, cursor === undefined ? events.length : Number(cursor) || 0);
  const start = Math.max(
    0,
    end - (historyWindowOptions(cursor, limit).limit ?? DEFAULT_HISTORY_WINDOW),
  );
  return {
    events: events.slice(start, end),
    ...(start > 0 ? { olderCursor: String(start) } : {}),
  };
}

const DEFAULT_STREAMING_COALESCE_MS = 40;
const DEFAULT_STREAMING_COALESCE_MAX_BYTES = 64 * 1024;

function dedupeProviderSessionIds(providerSessionIds: readonly string[]): string[] {
  return [...new Set(providerSessionIds.filter(Boolean))];
}

export class StreamingTranscriptPersistenceError extends Error {
  readonly isReported = true;

  constructor(
    readonly appSessionId: string,
    readonly sourceSessionId: string,
    cause: unknown,
  ) {
    super(`Could not persist streaming transcript: ${errMsg(cause)}`, { cause });
    this.name = 'StreamingTranscriptPersistenceError';
  }
}

export function isReportedStreamingTranscriptError(
  error: unknown,
): error is StreamingTranscriptPersistenceError {
  return error instanceof StreamingTranscriptPersistenceError && error.isReported;
}

function streamingSourceKey(appSessionId: string, sourceSessionId: string): string {
  return `${appSessionId}\u0000${sourceSessionId}`;
}

// The shape an answered `AskUser` call has on every harness that writes one.
function answeredQuestionsText(answers: QuestionAnswer[]): string {
  return answers
    .map(
      (answer, index) =>
        `${String(index + 1)}. [question] ${answer.question}\n[answer] ${answerText(answer)}`,
    )
    .join('\n\n');
}

function questionResult(
  outcome: QuestionOutcome,
): Pick<TranscriptEvent, 'text' | 'isError' | 'interrupted'> {
  if (outcome === 'dismissed') return { text: 'The user dismissed the question.', isError: true };
  if (outcome === 'unsent')
    return { text: 'Stopped before the answer was read.', interrupted: true };
  return { text: answeredQuestionsText(outcome) };
}

export class SessionTimeline {
  private statusSeq = 0;
  private readonly loaders: SessionTimelineLoaders;
  private readonly streaming: StreamingDeltaCoalescer;
  private readonly streamingFlushFailures = new Map<string, StreamingTranscriptPersistenceError>();
  private readonly childWindowFingerprints = new Map<string, string>();
  private readonly transcripts = new TimelineTranscripts((id) =>
    this.dependencies.registry.resolveSummary(id),
  );

  constructor(private readonly dependencies: SessionTimelineDependencies) {
    this.loaders = dependencies.loaders ?? {
      list: loadSessionHistory,
      hydrateMission: hydrateHistoricalSession,
      resolveChain: resolveSessionChain,
      transcriptWindow: loadSessionTranscriptWindow,
      attachTurnOutline: attachSessionTurnOutline,
      turnSlice: loadSessionTurnSlice,
      openTranscriptWindow: loadOpenTranscriptWindow,
    };
    this.streaming = new StreamingDeltaCoalescer({
      windowMs: dependencies.streamingCoalesceMs ?? DEFAULT_STREAMING_COALESCE_MS,
      maxBytes: dependencies.streamingCoalesceMaxBytes ?? DEFAULT_STREAMING_COALESCE_MAX_BYTES,
      deliver: (event) => {
        this.deliverStreamingRun(event);
      },
    });
  }

  list(): void {
    try {
      this.dependencies.emit({ type: 'history.list', sessions: this.loaders.list() });
    } catch (error) {
      this.dependencies.emitError({ message: errMsg(error) });
    }
  }

  // Transcript reads cross the threadpool now, so loads resolve later than
  // they are requested. Loads of one conversation stay serialized in request
  // order — the ordering synchronous loading guaranteed — while independent
  // conversations load concurrently.
  private readonly historyLoadChains = new Map<string, Promise<void>>();

  private enqueueHistoryLoad(key: string, work: () => Promise<void>): Promise<void> {
    const tail = this.historyLoadChains.get(key) ?? Promise.resolve();
    const run = tail.then(work).catch((error: unknown) => {
      // Load bodies emit their own failures; an escape is a bug, and it must
      // not poison the conversation's load chain.
      console.error('Session history load failed unexpectedly:', error);
    });
    this.historyLoadChains.set(key, run);
    void run.then(() => {
      if (this.historyLoadChains.get(key) === run) this.historyLoadChains.delete(key);
    });
    return run;
  }

  load(
    appSessionIdOrProviderSessionId: string,
    cursor?: string,
    limit?: number,
    turnRange?: TranscriptTurnRange,
  ): Promise<void> {
    const key =
      this.dependencies.registry.resolveSummary(appSessionIdOrProviderSessionId)?.appSessionId ??
      appSessionIdOrProviderSessionId;
    return this.enqueueHistoryLoad(key, () =>
      this.performLoad(appSessionIdOrProviderSessionId, cursor, limit, turnRange),
    );
  }

  private async performLoad(
    appSessionIdOrProviderSessionId: string,
    cursor?: string,
    limit?: number,
    turnRange?: TranscriptTurnRange,
  ): Promise<void> {
    const summary = this.dependencies.registry.resolveSummary(appSessionIdOrProviderSessionId);
    const appSessionId = summary?.appSessionId ?? appSessionIdOrProviderSessionId;
    const providerSessionId = summary?.providerSessionId ?? appSessionIdOrProviderSessionId;
    try {
      if (turnRange) {
        const slice = await this.loadStandardSlice(appSessionId, providerSessionId, turnRange);
        const transcripts = slice.transcripts.map((event) =>
          event.appSessionId === appSessionId ? event : { ...event, appSessionId },
        );
        this.record(transcripts);
        this.emitHistory({
          appSessionId,
          progress: [],
          transcripts,
          mode: 'slice',
          turnRange: slice.turnRange,
        });
        return;
      }
      const history: {
        progress: ProgressEntry[];
        transcripts: TranscriptEvent[];
        olderCursor?: string;
        turnOutline?: TranscriptTurnOutline[];
        pullRequestUpdates?: TimedPullRequestUpdate[];
      } =
        summary?.sessionPurpose === 'mission-control'
          ? await this.loaders.hydrateMission(appSessionId, historyWindowOptions(cursor, limit))
          : await this.loadStandard(appSessionId, providerSessionId, cursor, limit, {
              includePullRequestUpdates: !cursor && summary?.provider === 'droid',
            });
      // Parser events already carry this session's identity; only a loader
      // row stamped otherwise (never the transcript chain) needs the copy.
      const transcripts = history.transcripts.map((event) =>
        event.appSessionId === appSessionId ? event : { ...event, appSessionId },
      );
      this.record(transcripts);
      if (cursor) {
        this.emitHistory({
          appSessionId,
          progress: [],
          transcripts,
          mode: 'prepend',
          ...(history.olderCursor ? { olderCursor: history.olderCursor } : {}),
        });
        return;
      }
      this.emitHistory({
        appSessionId,
        progress: history.progress,
        transcripts,
        childSessions: this.dependencies.getChildSessions(appSessionId),
        mode: 'replace',
        ...(history.olderCursor ? { olderCursor: history.olderCursor } : {}),
        ...(history.turnOutline ? { turnOutline: history.turnOutline } : {}),
        ...(history.pullRequestUpdates?.length
          ? { pullRequestUpdates: history.pullRequestUpdates }
          : {}),
      });
    } catch (error) {
      if (turnRange) {
        this.dependencies.emit({
          type: 'session.history.error',
          appSessionId,
          message: errMsg(error),
          turnRange,
        });
        return;
      }
      if (cursor) {
        this.emitHistory({
          appSessionId,
          progress: [],
          transcripts: [],
          mode: 'prepend',
        });
        return;
      }
      if (this.dependencies.registry.getLive(appSessionId)) {
        this.emitHistory({
          appSessionId,
          progress: [],
          transcripts: [],
          childSessions: this.dependencies.getChildSessions(appSessionId),
          mode: 'replace',
        });
        return;
      }
      const message = errMsg(error);
      this.dependencies.emit({ type: 'session.history.error', appSessionId, message });
      this.dependencies.emitError({
        appSessionId,
        providerSessionId,
        message,
        recoverable: true,
      });
    }
  }

  loadChildHistory(query: {
    appSessionId: string;
    childSessionId: string;
    childProviderSessionIds: readonly string[];
    role: SessionRole;
    cursor?: string;
    limit?: number;
    mode?: 'refresh';
  }): Promise<void> {
    return this.enqueueHistoryLoad(`${query.appSessionId}\u0000${query.childSessionId}`, () =>
      this.performLoadChildHistory(query),
    );
  }

  private childChain(
    childSessionId: string,
    childProviderSessionIds: readonly string[],
    currentProviderSessionId: string,
  ): string[] {
    const discovered = this.loaders.resolveChain(childSessionId, currentProviderSessionId);
    return dedupeProviderSessionIds([
      ...childProviderSessionIds.slice(0, -1),
      ...discovered.filter((id) => id !== currentProviderSessionId),
      currentProviderSessionId,
    ]);
  }

  private async readHarnessRecord(
    appSessionId: string,
    childSessionId: string,
    providerSessionId: string,
  ): Promise<TranscriptEvent[] | undefined> {
    const parent = this.dependencies.registry.resolveSummary(appSessionId);
    if (!parent?.providerSessionId) return undefined;
    const group = this.dependencies
      .getChildSessions(appSessionId)
      .find((child) => child.childSessionId === childSessionId)?.group;
    return this.dependencies.readAgentTranscript?.(parent.provider, {
      appSessionId,
      parentProviderSessionId: parent.providerSessionId,
      cwd: parent.cwd,
      providerSessionId,
      ...(group ? { group } : {}),
    });
  }

  private async performLoadChildHistory({
    appSessionId,
    childSessionId,
    childProviderSessionIds,
    role,
    cursor,
    limit,
    mode,
  }: {
    appSessionId: string;
    childSessionId: string;
    childProviderSessionIds: readonly string[];
    role: SessionRole;
    cursor?: string;
    limit?: number;
    mode?: 'refresh';
  }): Promise<void> {
    try {
      const currentProviderSessionId = childProviderSessionIds.at(-1) ?? childSessionId;
      const harnessRecord = await this.readHarnessRecord(
        appSessionId,
        childSessionId,
        currentProviderSessionId,
      );
      const window = harnessRecord
        ? recordWindow(harnessRecord, cursor, limit)
        : await this.loaders.transcriptWindow(
            appSessionId,
            this.childChain(childSessionId, childProviderSessionIds, currentProviderSessionId),
            historyWindowOptions(cursor, limit, role),
          );
      const transcripts = window.events.map((event) => ({
        ...event,
        appSessionId,
        sourceSessionId: childSessionId,
        role,
      }));
      let fingerprintedWindow: { key: string; fingerprint: string } | undefined;
      if (!cursor) {
        const fingerprint = createHash('sha256')
          .update(JSON.stringify({ transcripts, olderCursor: window.olderCursor }))
          .digest('hex');
        const key = `${appSessionId}\u0000${childSessionId}`;
        if (mode === 'refresh') {
          if (this.childWindowFingerprints.get(key) === fingerprint) return;
          fingerprintedWindow = { key, fingerprint };
        }
      }
      this.emitHistory({
        appSessionId,
        childSessionId,
        progress: [],
        transcripts,
        mode: mode ?? (cursor ? 'prepend' : 'replace'),
        ...(window.olderCursor ? { olderCursor: window.olderCursor } : {}),
      });
      if (fingerprintedWindow) {
        // The map only deduplicates emissions, so dropping entries is always
        // safe; bound it rather than growing for the sidecar's lifetime.
        if (this.childWindowFingerprints.size >= 256) this.childWindowFingerprints.clear();
        this.childWindowFingerprints.set(fingerprintedWindow.key, fingerprintedWindow.fingerprint);
      }
    } catch (error) {
      const providerSessionId = childProviderSessionIds.at(-1) ?? childSessionId;
      const message = errMsg(error);
      this.dependencies.emit({
        type: 'session.history.error',
        appSessionId,
        childSessionId,
        message,
      });
      this.dependencies.emitError({
        appSessionId,
        providerSessionId,
        message,
        recoverable: true,
      });
    }
  }

  /** The newest events of a conversation's stored transcript, as `page` reads them. */
  async tail(appSessionId: string, limit: number, fullText = false): Promise<TranscriptEvent[]> {
    return (await this.page(appSessionId, { limit, fullText })).events;
  }

  /**
   * A page of a conversation's stored transcript, the newest unless a cursor
   * names an older one, for a caller that only looks at it: nothing is recorded
   * or sent to the window.
   */
  async page(
    appSessionId: string,
    { cursor, limit, fullText }: { cursor?: string; limit?: number; fullText?: boolean } = {},
  ): Promise<{ events: TranscriptEvent[]; olderCursor?: string }> {
    const summary = this.dependencies.registry.resolveSummary(appSessionId);
    if (!summary) throw new Error(`Session history not found for ${appSessionId}`);
    const providerSessionId = summary.providerSessionId ?? summary.appSessionId;
    // An open session's file joins the history index only when the session
    // closes, so until then it is read where it is written.
    const openFile =
      this.transcripts.path(summary.appSessionId) ??
      this.dependencies.liveSessionFile?.(providerSessionId);
    // Lines still in the write queue land before either file is read.
    await this.transcripts.written(summary.appSessionId);
    const chain = this.loaders.resolveChain(summary.appSessionId, providerSessionId);
    const options = { cursor, limit, fullText };
    if (chain.length > 0)
      return this.loaders.transcriptWindow(summary.appSessionId, chain, options);
    if (openFile) return this.loaders.openTranscriptWindow(summary.appSessionId, openFile, options);
    throw new Error(`Session history not found for ${providerSessionId}`);
  }

  /** The newest page as far as the chat has got, so a message still being written ends it. */
  async pageToNow(appSessionId: string): ReturnType<SessionTimeline['page']> {
    for (;;) {
      const written = this.transcripts.written(appSessionId);
      const page = await this.page(appSessionId);
      // A line stored meanwhile is in neither, so it is read again.
      if (this.transcripts.written(appSessionId) !== written) continue;
      return { ...page, events: [...page.events, ...this.transcripts.openEvents(appSessionId)] };
    }
  }

  useTranscript(appSessionId: string, transcript: TimelineTranscript): void {
    this.transcripts.use(appSessionId, transcript);
  }

  async releaseTranscript(appSessionId: string): Promise<void> {
    await this.transcripts.release(appSessionId);
  }

  hasTranscript(appSessionId: string): boolean {
    return this.transcripts.path(appSessionId) !== undefined;
  }

  canRecordDelivery(appSessionId: string): boolean {
    return this.transcripts.canRecordDelivery(appSessionId);
  }

  readTranscript(appSessionId: string): Promise<string> | undefined {
    return this.transcripts.read(appSessionId);
  }

  // The renderer already showed the prompt; only persist it here.
  recordPrompt(
    appSessionId: string,
    prompt: string,
    steered = false,
    deliveryId?: string,
  ): void | Promise<void> {
    return this.transcripts.recordPrompt(appSessionId, prompt, steered, deliveryId);
  }

  recordDeliveryAccepted(appSessionId: string, deliveryId: string): void | Promise<void> {
    return this.transcripts.recordDeliveryAccepted(appSessionId, deliveryId);
  }

  append(event: TranscriptEvent): void {
    // Non-streaming appends (status lines, compaction dividers, replay) must
    // never overtake their own source's buffered delta run.
    this.streaming.flushSource(event.appSessionId, streamingEventOwner(event));
    this.recordAndEmit(event);
  }

  appendStreaming(event: TranscriptEvent): void {
    this.streaming.accept(event);
  }

  // Emits every buffered delta run immediately. Shutdown only: turn settlement
  // and mid-turn side effects flush the one source that owns the run.
  flushStreaming(): void {
    this.streaming.flushAll();
  }

  flushStreamingFor(appSessionId: string, sourceSessionId: string): void {
    this.streaming.flushSource(appSessionId, sourceSessionId);
  }

  async settleStreaming(appSessionId: string, sourceSessionId: string): Promise<void> {
    let flushError: Error | undefined;
    try {
      this.streaming.endTurn(appSessionId, sourceSessionId);
      // The primary tail is recorded, so its open stored message is complete. A
      // child's turn settling must not split the parent's message in two.
      if (sourceSessionId === appSessionId) await this.transcripts.flush(appSessionId);
    } catch (error) {
      flushError =
        error instanceof Error
          ? error
          : new Error('Could not persist streaming transcript', { cause: error });
    }
    const key = streamingSourceKey(appSessionId, sourceSessionId);
    const failure = this.streamingFlushFailures.get(key);
    if (failure) {
      this.streamingFlushFailures.delete(key);
      throw failure;
    }
    if (flushError) throw flushError;
  }

  private deliverStreamingRun(event: TranscriptEvent): void {
    try {
      this.recordAndEmit(event);
    } catch (error) {
      throw this.rememberStreamingFailure(event, error);
    }
  }

  private rememberStreamingFailure(
    event: TranscriptEvent,
    cause: unknown,
  ): StreamingTranscriptPersistenceError {
    const sourceSessionId = streamingEventOwner(event);
    const key = streamingSourceKey(event.appSessionId, sourceSessionId);
    const existing = this.streamingFlushFailures.get(key);
    if (existing) return existing;
    const failure = new StreamingTranscriptPersistenceError(
      event.appSessionId,
      sourceSessionId,
      cause,
    );
    this.streamingFlushFailures.set(key, failure);
    if (event.role === 'primary') {
      this.dependencies.emitError({
        appSessionId: event.appSessionId,
        message: failure.message,
        recoverable: true,
      });
    } else {
      this.dependencies.emit({
        type: 'child.error',
        parentAppSessionId: event.appSessionId,
        childSessionId: event.sourceSessionId,
        operation: 'send',
        requestId: null,
        code: 'child.transcript_persist_failed',
        message: `Unable to persist buffered child output: ${errMsg(cause)}`,
        recoverable: true,
      });
    }
    return failure;
  }

  private recordAndEmit(event: TranscriptEvent): void {
    this.dependencies.history.recordEvent(event);
    this.transcripts.append(event, (message) => {
      this.dependencies.emitError({
        appSessionId: event.appSessionId,
        message: `Could not persist the session transcript: ${message}`,
        recoverable: true,
      });
    });
    this.emitRecordedEvent(event);
  }

  private emitRecordedEvent(event: TranscriptEvent): void {
    // Emit timing covers handoff into the ordered bridge queue. Priority or
    // size-boundary events can synchronously trigger a flush inside that call;
    // transportMs isolates the serialization + fan-out slice. Persistence is
    // measured independently by the worker-backed persistence queue.
    const emitStartedAt = performance.now();
    this.dependencies.emit({ type: 'event.appended', event });
    hotPathMetrics.recordEmit(performance.now() - emitStartedAt);
  }

  // A status row that belongs to the conversation: it is stored and replays
  // when the session is reopened.
  appendStatus(
    appSessionId: string,
    text: string,
    compactType?: CompactType,
    sourceSessionId = appSessionId,
    role: SessionRole = 'primary',
  ): void {
    const ts = this.clock();
    this.append({
      id: this.noticeId('status', ts),
      appSessionId,
      sourceSessionId,
      role,
      ts,
      kind: 'status',
      text,
      ...(compactType ? { compactType } : {}),
    });
  }

  // A prompt nobody typed: the parent agent's brief to one of its children.
  // `recordPrompt` only persists, because the renderer draws the user's own
  // prompt as it is sent; this one has never been drawn, so it goes through
  // `append` and reaches the child's pane as the same bubble the chat gives a
  // user's prompt.
  appendPrompt(
    appSessionId: string,
    text: string,
    sourceSessionId = appSessionId,
    role: SessionRole = 'primary',
  ): void {
    const ts = this.clock();
    this.append({
      id: this.noticeId('prompt', ts),
      appSessionId,
      sourceSessionId,
      role,
      ts,
      kind: 'text',
      author: 'user',
      text,
    });
  }

  // A prompt the chat has not drawn yet: one nobody typed (an automation's, a
  // project thread's, another chat's), or a steer at the moment the model takes
  // it in, into the running turn (steered) or as a turn of its own. It is
  // stored the way an ordinary prompt is and shown the way its replay will
  // read, so a restored chat sees the two as one row.
  announcePrompt(
    appSessionId: string,
    prompt: string,
    steered = false,
    steerId?: string,
    deliveryId?: string,
  ): void | Promise<void> {
    const ts = this.clock();
    const emitPrompt = () => {
      this.streaming.flushSource(appSessionId, appSessionId);
      this.emitRecordedEvent({
        id: this.noticeId('prompt', ts),
        appSessionId,
        sourceSessionId: 'user',
        role: 'primary',
        ts,
        kind: 'text',
        author: 'user',
        ...userPromptDisplay(prompt),
        ...(steered ? { steered: true } : {}),
        ...(steerId ? { steerId } : {}),
        ...(deliveryId ? { deliveryId, ...answeredByOf(deliveryId) } : {}),
      });
    };
    if (deliveryId) {
      const writing = this.recordPrompt(appSessionId, prompt, steered, deliveryId);
      if (!writing) return undefined;
      return writing.then(() => {
        emitPrompt();
      });
    }
    emitPrompt();
    return this.recordPrompt(appSessionId, prompt, steered, deliveryId);
  }

  // Bot's answer to a question the chat is waiting on, which the waiting tool
  // call takes in, so it is never a turn of its own. Only an answer `land`
  // handed over is shown and stored, as Bot's, with its delivery accepted; one
  // that missed leaves no row, so a fallback under the same id is the only one.
  async recordAnswer(
    appSessionId: string,
    answer: string,
    deliveryId: string,
    land: () => boolean,
  ): Promise<boolean> {
    if (!land()) return false;
    try {
      await this.announcePrompt(appSessionId, answer, true, undefined, deliveryId);
      await this.recordDeliveryAccepted(appSessionId, deliveryId);
    } catch {
      // It was handed over; a restart reads the answer as unknown and never sends it again.
    }
    return true;
  }

  // How a question asked while working ended, on that question's own row.
  appendQuestionOutcome(appSessionId: string, toolUseId: string, outcome: QuestionOutcome): void {
    const ts = this.clock();
    this.append({
      id: this.noticeId('answer', ts),
      appSessionId,
      sourceSessionId: appSessionId,
      role: 'primary',
      ts,
      kind: 'tool_result',
      toolName: 'AskUser',
      toolUseId,
      ...questionResult(outcome),
    });
  }

  // A status row that is only true right now — a CLI booting, a turn stopping
  // to send now. Shown live, never stored.
  appendProgress(appSessionId: string, text: string): void {
    const ts = this.clock();
    this.append({
      id: this.noticeId('status', ts),
      appSessionId,
      sourceSessionId: appSessionId,
      role: 'primary',
      ts,
      kind: 'status',
      text,
      transient: true,
    });
  }

  // How a turn or a session ended badly. Stored, so a chat that crashed still
  // reads that way after a restart.
  appendError(
    appSessionId: string,
    text: string,
    details: Pick<TranscriptEvent, 'errorKind' | 'resetsAt'> = {},
  ): void {
    const ts = this.clock();
    this.append({
      id: this.noticeId('error', ts),
      appSessionId,
      sourceSessionId: appSessionId,
      role: 'primary',
      ts,
      kind: 'error',
      text,
      isError: true,
      ...details,
    });
  }

  private clock(): number {
    return (this.dependencies.now ?? Date.now)();
  }

  private noticeId(kind: 'status' | 'error' | 'prompt' | 'answer', ts: number): string {
    return `${kind}-${ts.toString(36)}-${(this.statusSeq++).toString(36)}`;
  }

  appendCompaction(
    appSessionId: string,
    removedCount: number,
    sourceSessionId = appSessionId,
    role: SessionRole = 'primary',
    summaryId?: string,
  ): void {
    const now = this.dependencies.now ?? Date.now;
    const ts = now();
    this.append({
      id: summaryId
        ? `compaction-${sourceSessionId}-${summaryId}`
        : `compaction-${ts.toString(36)}-${(this.statusSeq++).toString(36)}`,
      appSessionId,
      sourceSessionId,
      role,
      ts,
      kind: 'compaction',
      removedCount,
      compactType: 'auto',
    });
  }

  private async loadStandard(
    appSessionId: string,
    providerSessionId: string,
    cursor?: string,
    limit?: number,
    { includePullRequestUpdates }: { includePullRequestUpdates?: boolean } = {},
  ): Promise<{
    progress: ProgressEntry[];
    transcripts: TranscriptEvent[];
    olderCursor?: string;
    turnOutline?: TranscriptTurnOutline[];
    pullRequestUpdates?: TimedPullRequestUpdate[];
  }> {
    const chain = this.loaders.resolveChain(appSessionId, providerSessionId);
    if (chain.length === 0) throw new Error(`Session history not found for ${providerSessionId}`);
    const window = await this.loaders.transcriptWindow(appSessionId, chain, {
      ...historyWindowOptions(cursor, limit),
      ...(includePullRequestUpdates ? { includePullRequestUpdates: true } : {}),
    });
    const news = window.pullRequestUpdates ? { pullRequestUpdates: window.pullRequestUpdates } : {};
    if (!cursor && window.olderCursor && this.loaders.attachTurnOutline) {
      try {
        const outlined = await this.loaders.attachTurnOutline(
          appSessionId,
          chain,
          window.events,
          window.olderCursor,
          'primary',
        );
        return {
          ...news,
          progress: [],
          transcripts: outlined.events,
          ...(outlined.olderCursor ? { olderCursor: outlined.olderCursor } : {}),
          ...(outlined.turnOutline ? { turnOutline: outlined.turnOutline } : {}),
        };
      } catch (error) {
        console.error('Failed to attach session turn outline:', error);
      }
    }
    return {
      ...news,
      progress: [],
      transcripts: window.events,
      ...(window.olderCursor ? { olderCursor: window.olderCursor } : {}),
    };
  }

  private async loadStandardSlice(
    appSessionId: string,
    providerSessionId: string,
    turnRange: TranscriptTurnRange,
  ): Promise<{ transcripts: TranscriptEvent[]; turnRange: TranscriptTurnRange }> {
    const chain = this.loaders.resolveChain(appSessionId, providerSessionId);
    if (chain.length === 0) throw new Error(`Session history not found for ${providerSessionId}`);
    const sliceLoader = this.loaders.turnSlice ?? loadSessionTurnSlice;
    const slice = await sliceLoader(appSessionId, chain, turnRange, 'primary');
    return {
      transcripts: slice.events,
      turnRange: slice.turnRange,
    };
  }

  private emitHistory(page: SessionHistoryPage): void {
    this.dependencies.emit({
      type: 'session.history',
      appSessionId: page.appSessionId,
      ...(page.childSessionId ? { childSessionId: page.childSessionId } : {}),
      progress: page.progress,
      transcripts: page.transcripts,
      ...(page.childSessions ? { childSessions: page.childSessions } : {}),
      mode: page.mode,
      ...(page.olderCursor ? { olderCursor: page.olderCursor } : {}),
      ...(page.turnOutline ? { turnOutline: page.turnOutline } : {}),
      ...(page.turnRange ? { turnRange: page.turnRange } : {}),
      ...(page.pullRequestUpdates ? { pullRequestUpdates: page.pullRequestUpdates } : {}),
      loadedCount: page.transcripts.length,
      hasMore: Boolean(page.olderCursor),
    });
  }

  private record(events: TranscriptEvent[]): void {
    for (const event of events) this.dependencies.history.recordEvent(event);
  }
}
