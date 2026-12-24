import { existsSync, statSync } from 'node:fs';
import {
  canonicalPrUrl,
  type SessionRole,
  type TimedPullRequestUpdate,
  type TranscriptEvent,
  type TranscriptTurnOutline,
  type TranscriptTurnRange,
} from '@droidex/protocol';
import { SessionTranscriptReader, type TranscriptWindowCursor } from './sessionTranscript.js';
import { sessionNoticesRevision } from './sessionNotices.js';
import { canvasToolBindingsRevision } from './canvas/canvasToolBindings.js';

// How many orchestrator scrollback events to load per page (initial open and
// each lazy older-page fetch). Kept lean so opening or switching chats stays
// fast and older history loads on demand where the reader scrolls.
export const DEFAULT_HISTORY_WINDOW = 120;
// Per-segment span used to derive a global monotonic `seq` from a chain index +
// in-segment position. Must exceed any single segment's seq band: the reader
// assigns each line a LINE_EVENT_STRIDE band, so the ceiling is
// (1<<27)/256 = 524,288 lines per segment — multi-GB at the multi-KB lines
// real sessions store, far beyond any observed file.
const SEQ_SEGMENT_STRIDE = 1 << 27;
const MAX_TRANSCRIPT_READERS = 12;

export interface TranscriptWindowOptions {
  cursor?: string;
  limit?: number;
  role?: SessionRole;
  fullText?: boolean;
  includePullRequestUpdates?: boolean;
}

export interface TranscriptWindow {
  events: TranscriptEvent[];
  olderCursor?: string;
  pullRequestUpdates?: TimedPullRequestUpdate[];
}

// Transcript window cursors: "v2:<chainIdx>:<line>:<skip>" addresses a
// line/event position inside one segment; "v2:<chainIdx>:end" starts at a
// segment's tail. Pre-v2 cursors addressed item indexes that no longer exist;
// only their "<chainIdx>:end" form still maps, anything else ends paging
// cleanly (empty page, no cursor) instead of serving a wrong page.
function parseTranscriptCursor(
  cursor: string,
): { ci: number; from?: TranscriptWindowCursor } | null {
  const parts = cursor.split(':');
  if (parts[0] === 'v2') {
    const ci = Number(parts[1]);
    if (!Number.isInteger(ci) || ci < 0) return null;
    if (parts[2] === 'end' && parts.length === 3) return { ci };
    const from = parseTranscriptPosition(parts.slice(2));
    return from ? { ci, from } : null;
  }
  const ci = Number(parts[0]);
  if (parts.length === 2 && parts[1] === 'end' && Number.isInteger(ci) && ci >= 0) return { ci };
  return null;
}

function parseTranscriptPosition(parts: string[]): TranscriptWindowCursor | null {
  const line = Number(parts[0]);
  const skip = Number(parts[1]);
  const notice = parts.length === 3 ? Number(parts[2]) : undefined;
  if (
    (parts.length !== 2 && parts.length !== 3) ||
    !Number.isInteger(line) ||
    !Number.isInteger(skip)
  )
    return null;
  if (notice !== undefined && (!Number.isInteger(notice) || notice < -1)) return null;
  if (line < (notice === undefined ? 0 : -1) || skip < 0) return null;
  return { line, skip, ...(notice !== undefined ? { notice } : {}) };
}

export class HistoryTranscriptWindow {
  // Parsed-segment readers, LRU-bounded: repeat pages and session reopens hit a
  // warm reader instead of re-reading and re-parsing the file. Freshness is
  // validated by stat (mtime + size) on every window, so a live-appended or
  // compacted file is re-read exactly once per change. Entries hold the open
  // promise so overlapping windows share one in-flight line scan.
  private readonly readers = new Map<
    string,
    {
      mtimeMs: number;
      sizeBytes: number;
      appSessionId: string;
      role: SessionRole;
      reader: Promise<SessionTranscriptReader>;
    }
  >();

  // LRU-bounded chain turn-index cache keyed by session/role/chain paths and
  // validated by exact reader instance identity, so rapid slice hydration
  // reuses the assembled turn index without rebuilding it on every request.
  private readonly chainTurnIndexes = new Map<
    string,
    {
      readonly readers: readonly SessionTranscriptReader[];
      readonly leadingSpans: readonly { ci: number; startLine: number; endLine: number }[];
      readonly turns: readonly {
        readonly outline: TranscriptTurnOutline;
        readonly spans: readonly { ci: number; startLine: number; endLine: number }[];
      }[];
    }
  >();

  private async readerFor(
    appSessionId: string,
    providerSessionId: string,
    path: string,
    role: SessionRole,
  ): Promise<SessionTranscriptReader> {
    const stat = statSync(path);
    const cached = this.readers.get(path);
    if (
      cached?.mtimeMs === stat.mtimeMs &&
      cached.sizeBytes === stat.size &&
      cached.appSessionId === appSessionId &&
      cached.role === role
    ) {
      const reader = await cached.reader.catch(() => undefined);
      if (
        reader?.noticesRevision === sessionNoticesRevision(providerSessionId) &&
        reader.canvasBindingsRevision === canvasToolBindingsRevision(appSessionId)
      ) {
        this.readers.delete(path);
        this.readers.set(path, cached);
        return reader;
      }
    }
    const opened = SessionTranscriptReader.open(appSessionId, providerSessionId, path, role);
    const entry = {
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      appSessionId,
      role,
      reader: opened,
    };
    this.readers.delete(path);
    this.readers.set(path, entry);
    if (this.readers.size > MAX_TRANSCRIPT_READERS) {
      const oldest = this.readers.keys().next().value;
      if (oldest) this.readers.delete(oldest);
    }
    try {
      return await opened;
    } catch (error) {
      // A failed scan is retried by the next window rather than cached.
      if (this.readers.get(path) === entry) this.readers.delete(path);
      throw error;
    }
  }

  invalidate(): void {
    this.readers.clear();
    this.chainTurnIndexes.clear();
  }

  private async buildChainTurnIndex(
    appSessionId: string,
    chain: readonly { providerSessionId: string; path: string }[],
    role: SessionRole,
  ): Promise<{
    readonly readers: readonly SessionTranscriptReader[];
    readonly leadingSpans: readonly { ci: number; startLine: number; endLine: number }[];
    readonly turns: readonly {
      readonly outline: TranscriptTurnOutline;
      readonly spans: readonly { ci: number; startLine: number; endLine: number }[];
    }[];
  }> {
    const readers = await Promise.all(
      chain.map(({ providerSessionId, path }) =>
        this.readerFor(appSessionId, providerSessionId, path, role),
      ),
    );
    const cacheKey = `${appSessionId}\0${role}\0${chain
      .map((entry) => `${entry.providerSessionId}:${entry.path}`)
      .join('\0')}`;
    const cached = this.chainTurnIndexes.get(cacheKey);
    if (
      cached?.readers.length === readers.length &&
      cached.readers.every((reader, idx) => reader === readers[idx])
    ) {
      this.chainTurnIndexes.delete(cacheKey);
      this.chainTurnIndexes.set(cacheKey, cached);
      return cached;
    }
    const leadingSpans: { ci: number; startLine: number; endLine: number }[] = [];
    const turns: {
      outline: TranscriptTurnOutline;
      spans: { ci: number; startLine: number; endLine: number }[];
    }[] = [];
    for (let ci = 0; ci < readers.length; ci += 1) {
      const reader = readers[ci];
      const seg = reader.turnOutline(ci * SEQ_SEGMENT_STRIDE);
      if (seg.leadingEndLine >= 0) {
        const span = { ci, startLine: 0, endLine: seg.leadingEndLine };
        const previousTurn = turns.at(-1);
        if (previousTurn) {
          previousTurn.spans.push(span);
          previousTurn.outline.endSeq =
            ci * SEQ_SEGMENT_STRIDE + (seg.leadingEndLine + 2) * 256 - 1;
        } else {
          leadingSpans.push(span);
        }
      }
      for (const turn of seg.turns) {
        const turnIndex = turns.length;
        turns.push({
          outline: {
            turnIndex,
            promptEventId: turn.promptEventId,
            label: turn.label,
            ...(turn.reply !== undefined ? { reply: turn.reply } : {}),
            startSeq: turn.startSeq,
            endSeq: turn.endSeq,
            estimatedHeightPx: turn.estimatedHeightPx,
            promptLines: turn.promptLines,
            replyLines: turn.replyLines,
            ...(turn.hasWorkFold ? { hasWorkFold: true } : {}),
          },
          spans: [{ ci, startLine: turn.startLine, endLine: turn.endLine }],
        });
      }
    }
    const index = { readers, leadingSpans, turns };
    this.chainTurnIndexes.delete(cacheKey);
    this.chainTurnIndexes.set(cacheKey, index);
    if (this.chainTurnIndexes.size > MAX_TRANSCRIPT_READERS) {
      const oldest = this.chainTurnIndexes.keys().next().value;
      if (oldest) this.chainTurnIndexes.delete(oldest);
    }
    return index;
  }

  private readSpans(
    readers: readonly SessionTranscriptReader[],
    spans: readonly { ci: number; startLine: number; endLine: number }[],
  ): TranscriptEvent[] {
    if (spans.length === 0) return [];
    const merged: { ci: number; startLine: number; endLine: number }[] = [];
    for (const span of spans) {
      const last = merged.at(-1);
      if (last?.ci === span.ci && span.startLine <= last.endLine + 1) {
        last.endLine = Math.max(last.endLine, span.endLine);
      } else {
        merged.push({ ...span });
      }
    }
    const events: TranscriptEvent[] = [];
    for (const span of merged) {
      const reader = readers.at(span.ci);
      if (!reader) continue;
      events.push(
        ...reader.windowLineRange(span.startLine, span.endLine, span.ci * SEQ_SEGMENT_STRIDE),
      );
    }
    return events;
  }

  // Load ONLY the transcript events belonging to turns [start..end] inclusive
  // without touching intermediate segments or lines outside that range.
  async loadTurnSlice(
    sessionIndex: ReadonlyMap<string, string>,
    appSessionId: string,
    chainProviderSessionIds: string[],
    turnRange: TranscriptTurnRange,
    role: SessionRole = 'primary',
  ): Promise<{ events: TranscriptEvent[]; turnRange: TranscriptTurnRange }> {
    const chain = chainProviderSessionIds.flatMap((providerSessionId) => {
      const path = sessionIndex.get(providerSessionId);
      return path === undefined ? [] : [{ providerSessionId, path }];
    });
    if (chain.length === 0) return { events: [], turnRange };
    const { readers, leadingSpans, turns } = await this.buildChainTurnIndex(
      appSessionId,
      chain,
      role,
    );
    if (turns.length === 0) return { events: [], turnRange };
    const start = Math.max(0, Math.min(turns.length - 1, Math.floor(turnRange.start)));
    const end = Math.max(start, Math.min(turns.length - 1, Math.floor(turnRange.end)));
    const spans: { ci: number; startLine: number; endLine: number }[] = [];
    if (start === 0 && leadingSpans.length > 0) spans.push(...leadingSpans);
    for (let i = start; i <= end; i += 1) {
      spans.push(...turns[i].spans);
    }
    return {
      events: this.readSpans(readers, spans),
      turnRange: { start, end },
    };
  }

  // Align an initial paged tail window onto a complete turn boundary and build
  // the full-session turn outline so every turn is cleanly either hydrated or
  // an unloaded skeleton placeholder.
  async attachTurnOutline(
    sessionIndex: ReadonlyMap<string, string>,
    appSessionId: string,
    chainProviderSessionIds: string[],
    initialEvents: TranscriptEvent[],
    initialOlderCursor: string,
    role: SessionRole = 'primary',
  ): Promise<{
    events: TranscriptEvent[];
    olderCursor?: string;
    turnOutline?: TranscriptTurnOutline[];
  }> {
    const chain = chainProviderSessionIds.flatMap((providerSessionId) => {
      const path = sessionIndex.get(providerSessionId);
      return path === undefined ? [] : [{ providerSessionId, path }];
    });
    if (chain.length === 0) return { events: initialEvents, olderCursor: initialOlderCursor };
    const { readers, leadingSpans, turns } = await this.buildChainTurnIndex(
      appSessionId,
      chain,
      role,
    );
    if (turns.length < 2) return { events: initialEvents, olderCursor: initialOlderCursor };

    const pickedIds = new Set(initialEvents.map((ev) => ev.id));
    const firstCompleteIdx = turns.findIndex((turn) => pickedIds.has(turn.outline.promptEventId));
    const cursorBeforeTurn = (turnIdx: number): string | undefined => {
      const prevTurn = turns.at(turnIdx - 1);
      const prevSpan = prevTurn?.spans.at(-1);
      if (!prevSpan) return undefined;
      const prevReader = readers.at(prevSpan.ci);
      return prevReader && prevSpan.endLine >= prevReader.lineCount - 1
        ? `v2:${String(prevSpan.ci)}:end`
        : `v2:${String(prevSpan.ci)}:${String(prevSpan.endLine)}:0`;
    };
    const turnLineCount = (idx: number): number =>
      turns[idx].spans.reduce((sum, span) => sum + (span.endLine - span.startLine + 1), 0);
    // Ensure a cold open fills at least ~1.5 desktop screens so tool-heavy
    // short final turns do not open with skeletons visible inside the initial
    // viewport and immediately trigger a secondary slice fetch + layout shift.
    const expandTailToFillViewport = (baseStartIdx: number, existingLines: number): number => {
      if (initialEvents.length < 20) return baseStartIdx;
      let startIdx = baseStartIdx;
      let heightPx = 0;
      for (let i = startIdx; i < turns.length; i += 1) {
        heightPx += turns[i].outline.estimatedHeightPx;
      }
      let extraTurns = 0;
      let totalLines = existingLines;
      while (startIdx > 0 && heightPx < 1_100 && extraTurns < 4) {
        const candidateLines = turnLineCount(startIdx - 1);
        if (totalLines + candidateLines > 1_200) break;
        startIdx -= 1;
        totalLines += candidateLines;
        heightPx += turns[startIdx].outline.estimatedHeightPx;
        extraTurns += 1;
      }
      return startIdx;
    };

    if (firstCompleteIdx > 0) {
      const boundarySeq = turns[firstCompleteIdx].outline.startSeq;
      const aligned = initialEvents.filter((ev) => (ev.seq ?? Infinity) >= boundarySeq);
      if (aligned.length > 0) {
        const expandedStart = expandTailToFillViewport(firstCompleteIdx, 0);
        if (expandedStart < firstCompleteIdx) {
          const extraSpans: { ci: number; startLine: number; endLine: number }[] = [];
          if (expandedStart === 0 && leadingSpans.length > 0) extraSpans.push(...leadingSpans);
          for (let i = expandedStart; i < firstCompleteIdx; i += 1) {
            extraSpans.push(...turns[i].spans);
          }
          const prefix = this.readSpans(readers, extraSpans);
          return {
            events: [...prefix, ...aligned],
            olderCursor: expandedStart > 0 ? cursorBeforeTurn(expandedStart) : undefined,
            turnOutline: turns.map((turn) => turn.outline),
          };
        }
        return {
          events: aligned,
          olderCursor: cursorBeforeTurn(firstCompleteIdx),
          turnOutline: turns.map((turn) => turn.outline),
        };
      }
      return { events: initialEvents, olderCursor: initialOlderCursor };
    }
    if (firstCompleteIdx === -1) {
      const lastIdx = turns.length - 1;
      const lastTurnLines = turnLineCount(lastIdx);
      if (lastTurnLines <= 1_200) {
        const expandedStart = expandTailToFillViewport(lastIdx, lastTurnLines);
        const spans: { ci: number; startLine: number; endLine: number }[] = [];
        if (expandedStart === 0 && leadingSpans.length > 0) spans.push(...leadingSpans);
        for (let i = expandedStart; i <= lastIdx; i += 1) {
          spans.push(...turns[i].spans);
        }
        return {
          events: this.readSpans(readers, spans),
          olderCursor: expandedStart > 0 ? cursorBeforeTurn(expandedStart) : undefined,
          turnOutline: turns.map((turn) => turn.outline),
        };
      }
    }
    // Keep cursor paging without turnOutline when the final turn exceeds the
    // cold-open line cap (so slice hydration cannot burst an oversized turn in
    // one fetch) or when turn 0 is already loaded and only pre-turn-0 leading
    // events remain behind initialOlderCursor.
    return { events: initialEvents, olderCursor: initialOlderCursor };
  }

  // Window the primary transcript backward across the compaction chain.
  // Segments are read newest -> oldest only as far as needed to fill `limit`,
  // and each segment parses its lines lazily from the tail, so a months-long,
  // heavily-compacted chat opens fast and pages older history in on demand.
  async loadWindow(
    sessionIndex: ReadonlyMap<string, string>,
    appSessionId: string,
    chainProviderSessionIds: string[],
    opts: TranscriptWindowOptions = {},
  ): Promise<TranscriptWindow> {
    const chain = chainProviderSessionIds.flatMap((providerSessionId) => {
      const path = sessionIndex.get(providerSessionId);
      return path === undefined ? [] : [{ providerSessionId, path }];
    });
    return this.windowOf(appSessionId, chain, opts);
  }

  /** The same for a session still open, whose own file the history index does not know yet. */
  async loadOpenWindow(
    appSessionId: string,
    path: string,
    opts: TranscriptWindowOptions = {},
  ): Promise<TranscriptWindow> {
    if (!existsSync(path)) return { events: [] };
    return this.windowOf(appSessionId, [{ providerSessionId: appSessionId, path }], opts);
  }

  private async windowOf(
    appSessionId: string,
    chain: readonly { providerSessionId: string; path: string }[],
    opts: TranscriptWindowOptions,
  ): Promise<TranscriptWindow> {
    const limit = Math.max(1, opts.limit ?? DEFAULT_HISTORY_WINDOW);
    const role = opts.role ?? 'primary';
    if (chain.length === 0) return { events: [] };

    let startIdx = chain.length - 1;
    let from: TranscriptWindowCursor | undefined;
    if (opts.cursor) {
      const parsed = parseTranscriptCursor(opts.cursor);
      if (!parsed || parsed.ci >= chain.length) return { events: [] };
      startIdx = parsed.ci;
      from = parsed.from;
    }

    const picked: TranscriptEvent[] = [];
    let olderCursor: string | undefined;
    const segments = chain.slice(0, startIdx + 1).reverse();
    for (const [offset, { providerSessionId, path }] of segments.entries()) {
      const ci = startIdx - offset;
      const reader = opts.fullText
        ? await SessionTranscriptReader.open(appSessionId, providerSessionId, path, role, true)
        : await this.readerFor(appSessionId, providerSessionId, path, role);
      // Chain-derived monotonic order: older segments (lower ci) and earlier
      // in-segment positions sort first, independent of wall-clock ts.
      const window = reader.windowBackward(
        limit - picked.length,
        ci * SEQ_SEGMENT_STRIDE,
        ci === startIdx ? from : undefined,
      );
      picked.unshift(...window.events);
      if (window.older) {
        const notice = window.older.notice;
        olderCursor = `v2:${String(ci)}:${String(window.older.line)}:${String(window.older.skip)}${notice !== undefined ? `:${String(notice)}` : ''}`;
        break;
      }
      if (picked.length >= limit) {
        if (ci > 0) olderCursor = `v2:${String(ci - 1)}:end`;
        break;
      }
    }
    const page: TranscriptWindow = { events: picked, olderCursor };
    if (!opts.includePullRequestUpdates || opts.cursor || role !== 'primary') return page;

    const latest = new Map<string, TimedPullRequestUpdate>();
    for (const { providerSessionId, path } of chain) {
      const reader = await this.readerFor(appSessionId, providerSessionId, path, role);
      for (const entry of reader.pullRequestUpdates()) {
        const url = canonicalPrUrl(entry.update.url);
        latest.delete(url);
        latest.set(url, entry);
      }
    }
    return { ...page, pullRequestUpdates: [...latest.values()] };
  }
}
