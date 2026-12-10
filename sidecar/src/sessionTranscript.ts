// Lazy session transcript reader.
//
// Opening a session must not parse a multi-MB JSONL file upfront: the reader
// indexes line byte-offsets across the whole file, then preads and JSON.parses
// lines backward, newest first, only as far as each requested window needs.
// Paging older history parses a few hundred more lines per page instead of
// re-reading the whole file, and the bounded per-line parse memo makes repeat
// pages and reopens cheap. Because offsets are absolute, every message of an
// arbitrarily large session stays reachable by cursor.
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import {
  parseSessionLineEvents,
  type StoredMessageLine,
  type StoredSessionStart,
} from './sessionTranscriptParser.js';
import type { SessionRole, TranscriptEvent } from '@droidex/protocol';
import { readSessionNotices, sessionNoticesRevision } from './sessionNotices.js';
import {
  CanvasToolPresentation,
  canvasToolProvenance,
  type CanvasToolBinding,
} from './canvas/canvasToolPresentation.js';
import { canvasToolBindingsRevision, readCanvasToolBindings } from './canvas/canvasToolBindings.js';
import { storedMessageAnchors } from './providers/ProviderTranscriptAnchors.js';

// Stored-row shapes are owned by the parser module but re-exported here so
// the history path's import stays stable.
export type { StoredMessageLine, StoredSessionStart } from './sessionTranscriptParser.js';

// Byte budget for summary scans and message-chunk expansion. The lazy reader
// and worker-owned search index have no whole-file materialization cap.
export const MAX_SESSION_BYTES = 5_000_000;
// seq band per line: a line yields one event per content block, so (line,
// event-in-line) maps to a unique, stable, monotonically increasing seq
// within a segment. 256 far exceeds any real message's block count; a freak
// line with more blocks clamps onto the last band slot (order within that
// line is then kept by array order, not seq).
const LINE_EVENT_STRIDE = 256;
// Chunk size for the constructor's newline scan.
const LINE_SCAN_CHUNK_BYTES = 4 * 1024 * 1024;
// Bound on memoized parsed lines: paging deep into a huge session must not
// accumulate its entire parsed transcript in sidecar memory. Eviction is
// insertion-ordered and only costs a re-parse on revisit; 4,096 lines
// comfortably covers the largest history page plus scroll locality.
const MAX_MEMOIZED_LINES = 4_096;

// A position inside one segment's event stream: the next line to parse
// walking backward, plus how many of that line's tail events were already
// served (a page boundary can split one line's events across pages).
export interface TranscriptWindowCursor {
  line: number;
  skip: number;
  notice?: number;
}

// One shared, lazily-opened file descriptor per backward walk.
interface LazyFile {
  fd: number | null;
}

interface ParsedLine {
  events: TranscriptEvent[];
  anchors: Map<string, number>;
  messageSeqs: Map<string, number>;
}

// Read the bytes a summary scan can see: the whole file, or the
// newest MAX_SESSION_BYTES tail for oversized files (the partial first line
// of the window is dropped).
export function readSessionRawWindow(
  path: string,
  size: number,
): { text: string; trimmed: boolean } {
  if (size <= MAX_SESSION_BYTES) return { text: readFileSync(path, 'utf8'), trimmed: false };
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_SESSION_BYTES);
    readSync(fd, buffer, 0, MAX_SESSION_BYTES, size - MAX_SESSION_BYTES);
    const raw = buffer.toString('utf8');
    const firstNewline = raw.indexOf('\n');
    return {
      text: firstNewline >= 0 ? raw.slice(firstNewline + 1) : raw,
      trimmed: true,
    };
  } finally {
    closeSync(fd);
  }
}

export function parseTranscriptLines(
  appSessionId: string,
  providerSessionId: string,
  lines: readonly string[],
  role: SessionRole,
): TranscriptEvent[] {
  const events: TranscriptEvent[] = [];
  const canvas = new CanvasToolPresentation(readCanvasToolBindings(appSessionId));
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const stored = JSON.parse(trimmed) as StoredMessageLine | StoredSessionStart;
      events.push(
        ...parseSessionLineEvents(appSessionId, providerSessionId, role, stored, { canvas }),
      );
    } catch {
      /* skip partial/corrupt JSONL rows */
    }
  }
  return coalesceMessages(events);
}

function appendMessageChunk(older: TranscriptEvent, newer: TranscriptEvent): TranscriptEvent {
  return {
    ...older,
    text:
      newer.textUpdate?.kind === 'snapshot' ? newer.text : (older.text ?? '') + (newer.text ?? ''),
    endTs: newer.endTs ?? newer.ts,
    ...(newer.textUpdate?.kind === 'snapshot' ? { textUpdate: newer.textUpdate } : {}),
  };
}

function messageSnapshot(event: TranscriptEvent): TranscriptEvent {
  if (!event.textUpdate) return event;
  return {
    ...event,
    textUpdate: { messageId: event.textUpdate.messageId, kind: 'snapshot' },
  };
}

function coalesceMessages(events: TranscriptEvent[]): TranscriptEvent[] {
  // Corrections append to JSONL; replay exposes only the latest text per row id.
  const latestSpoken = new Set<string>();
  const uniqueEvents = events.some((event) => event.spoken)
    ? events
        .toReversed()
        .filter((event) => {
          if (!event.spoken) return true;
          if (latestSpoken.has(event.id)) return false;
          latestSpoken.add(event.id);
          return true;
        })
        .reverse()
    : events;
  const messages: TranscriptEvent[] = [];
  const indexes = new Map<string, number>();
  for (const event of uniqueEvents) {
    const index = event.textUpdate ? indexes.get(event.id) : undefined;
    if (index !== undefined) messages[index] = appendMessageChunk(messages[index], event);
    else {
      if (event.textUpdate) indexes.set(event.id, messages.length);
      messages.push(event);
    }
  }
  return messages.map(messageSnapshot);
}

const MARKER_ROLE_USER = Buffer.from('"role":"user"');
const MARKER_ROLE_USER_SP = Buffer.from('"role": "user"');
const MARKER_TOOL_RESULT = Buffer.from('"type":"tool_result"');
const MARKER_TOOL_RESULT_SP = Buffer.from('"type": "tool_result"');
const MARKER_ROLE_ASSISTANT = Buffer.from('"role":"assistant"');
const MARKER_ROLE_ASSISTANT_SP = Buffer.from('"role": "assistant"');
const MARKER_TYPE_TEXT = Buffer.from('"type":"text"');
const MARKER_TYPE_TEXT_SP = Buffer.from('"type": "text"');
// Longest marker above is 21 bytes; 24 bytes of tail overlap catches any
// marker split across a 4 MB chunk boundary without scanning whole lines twice.
const CHUNK_MARKER_OVERLAP_BYTES = 24;
const OUTLINE_PREVIEW_MAX_CHARS = 160;
const OUTLINE_ESTIMATE_SCAN_CHARS = 8_000;

interface LineScanResult {
  lineStarts: number[];
  userCandidateLines: number[];
  assistantTextCandidateLines: number[];
}

interface SegmentTurnSpan {
  promptEventId: string;
  label: string;
  reply?: string;
  startLine: number;
  endLine: number;
  startSeq: number;
  endSeq: number;
  estimatedHeightPx: number;
  promptLines: number;
  replyLines: number;
  hasWorkFold: boolean;
}

export interface SegmentTurnOutline {
  leadingEndLine: number;
  turns: SegmentTurnSpan[];
}

interface LineMarkerFlags {
  user: boolean;
  toolResult: boolean;
  assistant: boolean;
  text: boolean;
}

function scanSliceMarkers(slice: Buffer, flags: LineMarkerFlags): void {
  if (!flags.user && (slice.includes(MARKER_ROLE_USER) || slice.includes(MARKER_ROLE_USER_SP))) {
    flags.user = true;
  }
  if (
    !flags.toolResult &&
    (slice.includes(MARKER_TOOL_RESULT) || slice.includes(MARKER_TOOL_RESULT_SP))
  ) {
    flags.toolResult = true;
  }
  if (
    !flags.assistant &&
    (slice.includes(MARKER_ROLE_ASSISTANT) || slice.includes(MARKER_ROLE_ASSISTANT_SP))
  ) {
    flags.assistant = true;
  }
  if (!flags.text && (slice.includes(MARKER_TYPE_TEXT) || slice.includes(MARKER_TYPE_TEXT_SP))) {
    flags.text = true;
  }
}

function estimateOutlineWrappedLines(text: string, charsPerLine: number): number {
  const scanLen = Math.min(text.length, OUTLINE_ESTIMATE_SCAN_CHARS);
  let lines = 1;
  let col = 0;
  for (let i = 0; i < scanLen; i += 1) {
    if (text.charCodeAt(i) === 10 || ++col >= charsPerLine) {
      lines += 1;
      col = 0;
    }
  }
  return text.length > scanLen ? lines + Math.ceil((text.length - scanLen) / charsPerLine) : lines;
}

function isOutlineThreadReport(text: string): boolean {
  const trimmed = text.trimStart();
  return (
    trimmed.startsWith('Another DROIDEX chat ') || trimmed.startsWith('From DROIDEX, not the user:')
  );
}

// Estimate rendered markdown reply lines and vertical height from structural
// features (paragraph breaks, headings, code fences, list items, tables) so
// unloaded turn skeletons match real hydrated turns without full AST parsing.
function estimateOutlineMarkdownReply(text: string): { lines: number; heightPx: number } {
  const scanText =
    text.length > OUTLINE_ESTIMATE_SCAN_CHARS ? text.slice(0, OUTLINE_ESTIMATE_SCAN_CHARS) : text;
  const rawLines = scanText.split('\n');
  let inFence = false;
  let visualLines = 0;
  let heightPx = 20;
  let previousBlank = false;

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      heightPx += inFence ? 28 : 12;
      previousBlank = false;
      continue;
    }
    if (inFence) {
      const wrapped = Math.max(1, Math.ceil(raw.length / 74));
      visualLines += wrapped;
      heightPx += wrapped * 20;
      previousBlank = false;
      continue;
    }
    if (trimmed.length === 0) {
      if (!previousBlank && visualLines > 0) heightPx += 12;
      previousBlank = true;
      continue;
    }
    previousBlank = false;
    if (/^#{1,4}\s/.test(trimmed)) {
      const wrapped = Math.max(1, Math.ceil(trimmed.length / 56));
      visualLines += wrapped;
      heightPx += wrapped * 26 + 12;
    } else if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      if (!/^\|[\s:|-]+\|$/.test(trimmed)) {
        visualLines += 1;
        heightPx += 30;
      }
    } else if (/^(?:[-*+]|\d+\.)\s/.test(trimmed)) {
      const wrapped = Math.max(1, Math.ceil(trimmed.length / 72));
      visualLines += wrapped;
      heightPx += wrapped * 22 + 4;
    } else {
      const wrapped = Math.max(1, Math.ceil(trimmed.length / 76));
      visualLines += wrapped;
      heightPx += wrapped * 22;
    }
  }

  if (text.length > OUTLINE_ESTIMATE_SCAN_CHARS) {
    const extraLines = Math.ceil((text.length - OUTLINE_ESTIMATE_SCAN_CHARS) / 76);
    visualLines += extraLines;
    heightPx += extraLines * 22;
  }

  return {
    lines: Math.max(1, Math.min(24, visualLines)),
    heightPx: Math.max(44, Math.min(2_200, Math.round(heightPx))),
  };
}

function formatOutlinePromptLabel(text?: string, skills?: readonly string[]): string {
  const collapsed = (text ?? '').replace(/\s+/g, ' ').trim();
  const base = collapsed || (skills && skills.length > 0 ? skills.join(', ') : 'Message');
  return base.length > OUTLINE_PREVIEW_MAX_CHARS
    ? `${base.slice(0, OUTLINE_PREVIEW_MAX_CHARS).trimEnd()}…`
    : base;
}

function formatOutlineReplySnippet(text: string): string | undefined {
  const snippet = text.replace(/[`*#]/g, '').replace(/\s+/g, ' ').trim();
  if (!snippet) return undefined;
  return snippet.length > OUTLINE_PREVIEW_MAX_CHARS
    ? `${snippet.slice(0, OUTLINE_PREVIEW_MAX_CHARS).trimEnd()}…`
    : snippet;
}

function firstIndexAfter(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = low + ((high - low) >> 1);
    if (sorted[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}

// Byte offset of every line start in the file plus lightweight byte-pattern
// candidate indices for user prompts and assistant text replies, bounded to
// `size` so bytes appended after the stat are ignored (the reader cache
// re-keys on stat). Chunked through the threadpool so large sessions never
// stall the sidecar event loop.
async function scanLineStarts(path: string, size: number): Promise<LineScanResult> {
  if (size <= 0) {
    return { lineStarts: [], userCandidateLines: [], assistantTextCandidateLines: [] };
  }
  const starts = [0];
  const userCandidateLines: number[] = [];
  const assistantTextCandidateLines: number[] = [];
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(size, LINE_SCAN_CHUNK_BYTES));
    let position = 0;
    let currentLine = 0;
    const flags: LineMarkerFlags = {
      user: false,
      toolResult: false,
      assistant: false,
      text: false,
    };
    let carry = Buffer.alloc(0);
    const finishLine = () => {
      if (flags.user && !flags.toolResult) userCandidateLines.push(currentLine);
      else if (flags.assistant && flags.text) assistantTextCandidateLines.push(currentLine);
      flags.user = false;
      flags.toolResult = false;
      flags.assistant = false;
      flags.text = false;
      carry = Buffer.alloc(0);
      currentLine += 1;
    };
    while (position < size) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, size - position),
        position,
      );
      if (bytesRead <= 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      let segStart = 0;
      let newline = chunk.indexOf(10 /* \n */);
      while (newline !== -1) {
        const lineSlice = chunk.subarray(segStart, newline);
        if (carry.length > 0) {
          const bridge = Buffer.concat([
            carry,
            lineSlice.subarray(0, Math.min(lineSlice.length, CHUNK_MARKER_OVERLAP_BYTES)),
          ]);
          scanSliceMarkers(bridge, flags);
        }
        scanSliceMarkers(lineSlice, flags);
        finishLine();
        const next = position + newline + 1;
        if (next < size) starts.push(next);
        segStart = newline + 1;
        newline = chunk.indexOf(10, segStart);
      }
      if (segStart < bytesRead) {
        const tailSlice = chunk.subarray(segStart, bytesRead);
        if (carry.length > 0) {
          const bridge = Buffer.concat([
            carry,
            tailSlice.subarray(0, Math.min(tailSlice.length, CHUNK_MARKER_OVERLAP_BYTES)),
          ]);
          scanSliceMarkers(bridge, flags);
        }
        scanSliceMarkers(tailSlice, flags);
        const keep = Math.min(tailSlice.length, CHUNK_MARKER_OVERLAP_BYTES);
        carry = Buffer.from(tailSlice.subarray(tailSlice.length - keep));
      }
      position += bytesRead;
    }
    if (currentLine < starts.length) finishLine();
  } finally {
    await handle.close();
  }
  return { lineStarts: starts, userCandidateLines, assistantTextCandidateLines };
}

// One chain segment's transcript, parsed lazily from the tail. Opening scans
// the file once for line offsets; each window preads and parses only the
// lines it needs, walking backward from a cursor, so the first page of a
// huge session parses a few hundred lines instead of the whole file. Line
// indices are absolute file positions, which keeps cursors stable while the
// session is appended to.
export class SessionTranscriptReader {
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  readonly noticesRevision: string;
  readonly canvasBindingsRevision: string;
  private readonly notices: TranscriptEvent[];
  private readonly lineStarts: number[];
  private readonly userCandidateLines: number[];
  private readonly assistantTextCandidateLines: number[];
  private readonly parsedLines = new Map<number, ParsedLine>();
  private readonly canvasBindings: CanvasToolBinding[];
  private cachedTurnOutline: SegmentTurnOutline | null = null;

  static async open(
    appSessionId: string,
    providerSessionId: string,
    path: string,
    role: SessionRole,
    fullText = false,
  ): Promise<SessionTranscriptReader> {
    const stat = statSync(path);
    const scanned = await scanLineStarts(path, stat.size);
    return new SessionTranscriptReader(appSessionId, providerSessionId, path, role, fullText, {
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      ...scanned,
    });
  }

  private constructor(
    private readonly appSessionId: string,
    private readonly providerSessionId: string,
    private readonly path: string,
    private readonly role: SessionRole,
    private readonly fullText: boolean,
    scan: {
      mtimeMs: number;
      sizeBytes: number;
      lineStarts: number[];
      userCandidateLines: number[];
      assistantTextCandidateLines: number[];
    },
  ) {
    this.mtimeMs = scan.mtimeMs;
    this.sizeBytes = scan.sizeBytes;
    this.lineStarts = scan.lineStarts;
    this.userCandidateLines = scan.userCandidateLines;
    this.assistantTextCandidateLines = scan.assistantTextCandidateLines;
    this.noticesRevision = sessionNoticesRevision(providerSessionId);
    this.canvasBindingsRevision = canvasToolBindingsRevision(appSessionId);
    this.canvasBindings = readCanvasToolBindings(appSessionId);
    this.notices = this.noticesRevision
      ? readSessionNotices(appSessionId, providerSessionId, role)
      : [];
  }

  get lineCount(): number {
    return this.lineStarts.length;
  }

  // Build and memoize the lightweight turn outline for this segment by parsing
  // only candidate user-prompt lines and the first assistant text line after
  // each prompt. Returned spans carry segment-local positions shifted by seqBase.
  turnOutline(seqBase: number): SegmentTurnOutline {
    this.cachedTurnOutline ??= this.buildTurnOutline();
    if (seqBase === 0) return this.cachedTurnOutline;
    return {
      leadingEndLine: this.cachedTurnOutline.leadingEndLine,
      turns: this.cachedTurnOutline.turns.map((turn) => ({
        ...turn,
        startSeq: seqBase + turn.startSeq,
        endSeq: seqBase + turn.endSeq,
      })),
    };
  }

  private buildTurnOutline(): SegmentTurnOutline {
    const totalLines = this.lineStarts.length;
    if (totalLines === 0 || this.userCandidateLines.length === 0) {
      return { leadingEndLine: totalLines - 1, turns: [] };
    }
    const file: LazyFile = { fd: null };
    const prompts: { line: number; event: TranscriptEvent }[] = [];
    try {
      for (const lineIndex of this.userCandidateLines) {
        const { events } = this.parseLine(file, lineIndex);
        for (const ev of events) {
          if (ev.kind === 'text' && ev.author === 'user') {
            prompts.push({ line: lineIndex, event: ev });
          }
        }
      }
      if (prompts.length === 0) {
        return { leadingEndLine: totalLines - 1, turns: [] };
      }
      const turns: SegmentTurnSpan[] = [];
      for (let i = 0; i < prompts.length; i += 1) {
        const current = prompts[i];
        const next = prompts.at(i + 1);
        const startLine = current.line;
        const endLine =
          next === undefined ? totalLines - 1 : next.line === startLine ? startLine : next.line - 1;
        const startSeq = current.event.seq ?? (startLine + 1) * LINE_EVENT_STRIDE;
        const endSeq =
          next?.line === startLine
            ? Math.max(startSeq, (next.event.seq ?? startSeq + 1) - 1)
            : (endLine + 2) * LINE_EVENT_STRIDE - 1;

        let finalReplyText: string | undefined;
        // Historical turns fold intermediate tool work behind one collapsed row,
        // leaving the final assistant text message visible underneath. Scanning
        // backward from the last assistant-text candidate in this turn matches
        // both the visible reply snippet and its rendered height.
        let replyCursor = firstIndexAfter(this.assistantTextCandidateLines, endLine) - 1;
        let checkedReplies = 0;
        while (
          replyCursor >= 0 &&
          this.assistantTextCandidateLines[replyCursor] > startLine &&
          checkedReplies < 3
        ) {
          const replyLine = this.assistantTextCandidateLines[replyCursor];
          const { events } = this.parseLine(file, replyLine);
          for (let evIdx = events.length - 1; evIdx >= 0; evIdx -= 1) {
            const ev = events[evIdx];
            if (ev.kind === 'text' && ev.author !== 'user' && ev.text?.trim()) {
              finalReplyText = ev.text;
              break;
            }
          }
          if (finalReplyText !== undefined) break;
          replyCursor -= 1;
          checkedReplies += 1;
        }

        const promptText = current.event.text ?? '';
        const threadReport = isOutlineThreadReport(promptText);
        const rawPromptLines = threadReport ? 2 : estimateOutlineWrappedLines(promptText, 64);
        const promptLines = Math.max(1, Math.min(4, rawPromptLines));
        const turnLineSpan = Math.max(0, endLine - startLine);
        const hasWorkFold = turnLineSpan > 2 || (turnLineSpan >= 1 && finalReplyText === undefined);
        const replyEstimate = finalReplyText
          ? estimateOutlineMarkdownReply(finalReplyText)
          : { lines: 0, heightPx: 0 };
        const replyLines = replyEstimate.lines;
        const promptHeight = threadReport
          ? 108
          : Math.max(58, Math.min(260, 36 + rawPromptLines * 22));
        // Each folded "Worked for ..." row renders at ~35px plus the 16px list gap.
        const workHeight = hasWorkFold ? 51 : 0;
        const replyHeight = replyEstimate.heightPx > 0 ? 16 + replyEstimate.heightPx : 0;
        const estimatedHeightPx = Math.max(
          58,
          Math.min(2_600, promptHeight + workHeight + replyHeight),
        );

        const reply = finalReplyText ? formatOutlineReplySnippet(finalReplyText) : undefined;
        turns.push({
          promptEventId: current.event.id,
          label: formatOutlinePromptLabel(promptText, current.event.skills),
          ...(reply !== undefined ? { reply } : {}),
          startLine,
          endLine,
          startSeq,
          endSeq,
          estimatedHeightPx,
          promptLines,
          replyLines,
          hasWorkFold,
        });
      }
      return {
        leadingEndLine: prompts[0].line - 1,
        turns,
      };
    } finally {
      if (file.fd !== null) closeSync(file.fd);
    }
  }

  // Read and project ONLY lines [startLine..endLine] inclusive, expanding
  // backward strictly for anchored multi-line native messages. Used for
  // random-access turn slice hydration without reading unrelated history.
  windowLineRange(startLine: number, endLine: number, seqBase: number): TranscriptEvent[] {
    if (this.lineStarts.length === 0 && this.notices.length === 0) return [];
    const clampedStart = Math.max(0, Math.min(this.lineStarts.length - 1, startLine));
    const clampedEnd = Math.max(clampedStart, Math.min(this.lineStarts.length - 1, endLine));
    const file: LazyFile = { fd: null };
    try {
      let effectiveStart = clampedStart;
      const anchoredMessageIds = new Set<string>();
      const endByte =
        clampedEnd + 1 < this.lineStarts.length ? this.lineStarts[clampedEnd + 1] : this.sizeBytes;
      for (let line = clampedStart; line <= clampedEnd; line += 1) {
        const parsed = this.parseLine(file, line);
        for (const ev of parsed.events) {
          if (!ev.textUpdate) continue;
          const anchor = parsed.anchors.get(`${ev.kind}:${ev.textUpdate.messageId}`);
          if (anchor !== undefined && anchor < effectiveStart) {
            if (endByte - this.lineStarts[anchor] <= MAX_SESSION_BYTES) {
              effectiveStart = anchor;
              anchoredMessageIds.add(ev.id);
            }
          }
        }
      }

      const rawEvents: TranscriptEvent[] = [];
      for (let line = effectiveStart; line <= clampedEnd; line += 1) {
        const { events } = this.parseLine(file, line);
        for (const candidate of events) {
          if (line < clampedStart && !anchoredMessageIds.has(candidate.id)) continue;
          rawEvents.push(this.projectEvent(file, line, candidate));
        }
      }

      const coalesced = coalesceMessages(rawEvents);
      if (this.notices.length > 0) {
        const firstTs = clampedStart === 0 ? -Infinity : (coalesced[0]?.ts ?? -Infinity);
        const lastTs =
          clampedEnd >= this.lineStarts.length - 1 ? Infinity : (coalesced.at(-1)?.ts ?? Infinity);
        for (let n = 0; n < this.notices.length; n += 1) {
          const notice = this.notices[n];
          if (notice.ts < firstTs || notice.ts > lastTs) continue;
          let precedingSeq = 0;
          for (const ev of coalesced) {
            if (ev.ts <= notice.ts) precedingSeq = ev.seq ?? precedingSeq;
            else break;
          }
          coalesced.push({
            ...notice,
            seq: precedingSeq + (n + 1) / (this.notices.length + 1),
          });
        }
      }

      coalesced.sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0));
      return coalesced.map((e) => {
        const seq = seqBase + (e.seq ?? 0);
        if (!e.textUpdate) return { ...e, seq };
        return {
          ...e,
          seq,
          textUpdate: { messageId: e.textUpdate.messageId, kind: 'snapshot' },
        };
      });
    } finally {
      if (file.fd !== null) closeSync(file.fd);
    }
  }

  // Serve up to `limit` events ending at `from` (or the segment tail),
  // walking backward. Returned events are in forward (chronological) order
  // with seq = seqBase + segment-local position. `older` is set when the
  // segment still has unserved events below the returned page.
  windowBackward(
    limit: number,
    seqBase: number,
    from?: TranscriptWindowCursor,
  ): { events: TranscriptEvent[]; older?: TranscriptWindowCursor } {
    if (this.lineStarts.length === 0 && this.notices.length === 0) return { events: [] };
    // The fd opens lazily on the first memo miss and is shared across the
    // walk, so a fully-memoized repeat page never touches the file.
    const file: LazyFile = { fd: null };
    let collected: TranscriptEvent[];
    let older: TranscriptWindowCursor | undefined;
    try {
      ({ collected, older } = this.collectBackward(file, limit, from));
    } finally {
      if (file.fd !== null) closeSync(file.fd);
    }
    collected.reverse().sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0));
    return {
      events: collected.map((e) => {
        const seq = seqBase + (e.seq ?? 0);
        if (!e.textUpdate) return { ...e, seq };
        return {
          ...e,
          seq,
          textUpdate: { messageId: e.textUpdate.messageId, kind: 'snapshot' },
        };
      }),
      ...(older ? { older } : {}),
    };
  }

  // Walk lines backward from `from` (or the tail), collecting up to `limit`
  // events newest-first. `older` addresses the first unserved event.
  private collectBackward(
    file: LazyFile,
    limit: number,
    from?: TranscriptWindowCursor,
  ): { collected: TranscriptEvent[]; older?: TranscriptWindowCursor } {
    const collected: TranscriptEvent[] = []; // newest first
    const messageIndexes = new Map<string, number>();
    // This walk starts at the tail, where a spoken row's latest correction lives.
    const seenSpoken = new Set<string>();
    let line = from ? from.line : this.lineStarts.length - 1;
    let skip = from?.skip ?? 0;
    let notice = from ? (from.notice ?? -1) : this.notices.length - 1;
    let earliestMessageSeq = Infinity;
    let expansionStart: number | undefined;
    while (line >= 0 || notice >= 0) {
      if (
        collected.length >= limit &&
        (earliestMessageSeq === Infinity ||
          (line > 0 && (line + 2) * LINE_EVENT_STRIDE <= earliestMessageSeq))
      )
        break;
      const parsed = line >= 0 ? this.parseLine(file, line) : undefined;
      const events = parsed?.events ?? [];
      const candidate = events.at(-skip - 1);
      if (line >= 0 && !candidate) {
        line -= 1;
        skip = 0;
        continue;
      }
      const nextNotice = notice >= 0 ? this.notices.at(notice) : undefined;
      if (collected.length >= limit) {
        if (!candidate || (candidate.seq ?? 0) < earliestMessageSeq) break;
        expansionStart ??= this.lineStarts[line + 1] ?? this.sizeBytes;
        if (expansionStart - this.lineStarts[line] > MAX_SESSION_BYTES)
          throw new Error(
            'A native message spans more than 5 MB of interleaved history. Start a new chat to continue.',
          );
      }
      if (nextNotice && (!candidate || nextNotice.ts >= candidate.ts)) {
        // Notices sit after their preceding provider event, without changing
        // that event's stable line-based ordering or splitting its seq band.
        collected.push({
          ...nextNotice,
          seq: (candidate?.seq ?? 0) + (notice + 1) / (this.notices.length + 1),
        });
        notice -= 1;
      } else if (candidate) {
        const messageIndex = candidate.textUpdate ? messageIndexes.get(candidate.id) : undefined;
        if (candidate.textUpdate) {
          const anchor = parsed?.anchors.get(`${candidate.kind}:${candidate.textUpdate.messageId}`);
          // A start row lost to corruption leaves the message beginning here.
          const firstSeq =
            anchor === undefined
              ? undefined
              : this.parseLine(file, anchor).messageSeqs.get(candidate.id);
          earliestMessageSeq = Math.min(earliestMessageSeq, firstSeq ?? candidate.seq ?? 0);
        }
        if (!candidate.spoken || !seenSpoken.has(candidate.id)) {
          if (messageIndex !== undefined)
            collected[messageIndex] = appendMessageChunk(candidate, collected[messageIndex]);
          else {
            if (candidate.textUpdate) messageIndexes.set(candidate.id, collected.length);
            collected.push(this.projectEvent(file, line, candidate));
          }
          if (candidate.spoken) seenSpoken.add(candidate.id);
        }
        skip += 1;
        if (skip === events.length) {
          line -= 1;
          skip = 0;
        }
      }
    }
    return {
      collected,
      ...(line >= 0 || notice >= 0
        ? { older: { line, skip, ...(this.notices.length ? { notice } : {}) } }
        : {}),
    };
  }

  private projectEvent(file: LazyFile, line: number, candidate: TranscriptEvent): TranscriptEvent {
    if (candidate.kind !== 'tool_call' && candidate.kind !== 'tool_result') return candidate;
    const canvas = new CanvasToolPresentation(this.canvasBindings);
    if (candidate.kind === 'tool_call' || !candidate.toolUseId)
      return canvas.project(candidate, undefined, candidate.id);
    // Resolve against the preceding occurrence, not whichever page was visited
    // last. Calls outside the requested page remain available through the memo.
    for (let index = line; index >= 0; index -= 1) {
      const { events } = this.parseLine(file, index);
      const before = index === line ? events.indexOf(candidate) : events.length;
      for (let block = before - 1; block >= 0; block -= 1) {
        const call = events[block];
        if (call.kind !== 'tool_call' || call.toolUseId !== candidate.toolUseId) continue;
        const provenance = canvasToolProvenance(call.toolName, call.toolUseId);
        if (!provenance && !call.canvasActivity) return candidate;
        canvas.project(call, provenance, call.id);
        return canvas.project(candidate, undefined, call.id);
      }
    }
    return canvas.project(candidate);
  }

  private parseLine(file: LazyFile, index: number): ParsedLine {
    const hit = this.parsedLines.get(index);
    if (hit) return hit;
    // A cursor minted against a since-rewritten (compacted) file can address
    // lines past the end; serve nothing for them instead of a wrong page.
    if (index >= this.lineStarts.length)
      return { events: [], anchors: new Map(), messageSeqs: new Map() };
    const start = this.lineStarts[index];
    const end = index + 1 < this.lineStarts.length ? this.lineStarts[index + 1] : this.sizeBytes;
    let events: TranscriptEvent[] = [];
    let anchors = new Map<string, number>();
    if (end > start) {
      file.fd ??= openSync(this.path, 'r');
      const buffer = Buffer.alloc(end - start);
      readSync(file.fd, buffer, 0, end - start, start);
      const raw = buffer.toString('utf8').trim();
      if (raw) {
        try {
          const stored = JSON.parse(raw) as StoredMessageLine | StoredSessionStart;
          const lineEvents = parseSessionLineEvents(
            this.appSessionId,
            this.providerSessionId,
            this.role,
            stored,
            { fullText: this.fullText, canvas: null },
          );
          anchors = storedMessageAnchors(stored, index);
          events = lineEvents;
        } catch {
          /* skip partial/corrupt JSONL rows */
        }
      }
    }
    const base = (index + 1) * LINE_EVENT_STRIDE;
    const messageSeqs = new Map<string, number>();
    events.forEach((e, i) => {
      e.seq = base + Math.min(i, LINE_EVENT_STRIDE - 1);
      if (e.textUpdate && !messageSeqs.has(e.id)) messageSeqs.set(e.id, e.seq);
    });
    const parsed = { events, anchors, messageSeqs };
    this.parsedLines.set(index, parsed);
    if (this.parsedLines.size > MAX_MEMOIZED_LINES) {
      const oldest = this.parsedLines.keys().next().value;
      if (oldest !== undefined) this.parsedLines.delete(oldest);
    }
    return parsed;
  }
}
