// Lightweight byte-marker scanning and turn-outline estimation helpers for
// SessionTranscriptReader. Pure functions over raw line slices and parsed
// prompt/reply strings, kept separate from lazy file-window I/O.

const MARKER_ROLE_USER = Buffer.from('"role":"user"');
const MARKER_ROLE_USER_SP = Buffer.from('"role": "user"');
const MARKER_TOOL_RESULT = Buffer.from('"type":"tool_result"');
const MARKER_TOOL_RESULT_SP = Buffer.from('"type": "tool_result"');
const MARKER_ROLE_ASSISTANT = Buffer.from('"role":"assistant"');
const MARKER_ROLE_ASSISTANT_SP = Buffer.from('"role": "assistant"');
const MARKER_TYPE_TEXT = Buffer.from('"type":"text"');
const MARKER_TYPE_TEXT_SP = Buffer.from('"type": "text"');
const MARKER_PR_AUTOFIX_ID = Buffer.from('"pr-autofix:');

// Longest marker above is 21 bytes; 24 bytes of tail overlap catches any
// marker split across a 4 MB chunk boundary without scanning whole lines twice.
export const CHUNK_MARKER_OVERLAP_BYTES = 24;
const OUTLINE_PREVIEW_MAX_CHARS = 160;
const OUTLINE_ESTIMATE_SCAN_CHARS = 8_000;

export interface SegmentTurnSpan {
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

export interface LineMarkerFlags {
  user: boolean;
  toolResult: boolean;
  assistant: boolean;
  text: boolean;
  prAutofix: boolean;
}

export function scanSliceMarkers(slice: Buffer, flags: LineMarkerFlags): void {
  if (!flags.prAutofix && slice.includes(MARKER_PR_AUTOFIX_ID)) flags.prAutofix = true;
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

export function estimateOutlineWrappedLines(text: string, charsPerLine: number): number {
  const scanLen = Math.min(text.length, OUTLINE_ESTIMATE_SCAN_CHARS);
  let lines = 1;
  let col = 0;
  for (let i = 0; i < scanLen; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines += 1;
      col = 0;
    } else if (col >= charsPerLine) {
      lines += 1;
      col = 1;
    } else {
      col += 1;
    }
  }
  return text.length > scanLen ? lines + Math.ceil((text.length - scanLen) / charsPerLine) : lines;
}

export function isOutlineThreadReport(text: string): boolean {
  const trimmed = text.trimStart();
  return (
    trimmed.startsWith('Another DROIDEX chat ') || trimmed.startsWith('From DROIDEX, not the user:')
  );
}

// Estimate rendered markdown reply lines and vertical height from structural
// features (paragraph breaks, headings, code fences, list items, tables) so
// unloaded turn skeletons match real hydrated turns without full AST parsing.
export function estimateOutlineMarkdownReply(text: string): { lines: number; heightPx: number } {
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

function truncateOutlinePreview(text: string): string {
  if (text.length <= OUTLINE_PREVIEW_MAX_CHARS) return text;
  let end = OUTLINE_PREVIEW_MAX_CHARS;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

export function formatOutlinePromptLabel(text?: string, skills?: readonly string[]): string {
  const collapsed = (text ?? '').replace(/\s+/g, ' ').trim();
  const base = collapsed || (skills && skills.length > 0 ? skills.join(', ') : 'Message');
  return truncateOutlinePreview(base);
}

export function formatOutlineReplySnippet(text: string): string | undefined {
  const snippet = text.replace(/[`*#]/g, '').replace(/\s+/g, ' ').trim();
  return snippet ? truncateOutlinePreview(snippet) : undefined;
}

export function firstIndexAfter(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = low + ((high - low) >> 1);
    if (sorted[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}
