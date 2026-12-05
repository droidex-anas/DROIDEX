import type {
  ChildSessionSummary,
  ChildStatus,
  StreamFidelity,
  TranscriptEvent,
} from '@droidex/protocol';
import { childSessionKey, childSessionLatest, type ChildSessionActivity } from './childSessions';

export const CHILD_STREAM_PREVIEW_MAX_LINES = 3;
export const CHILD_STREAM_PREVIEW_MAX_CHARS = 280;

export type ChildStreamPhase =
  | 'queued'
  | 'starting'
  | 'streaming'
  | 'awaiting_approval'
  | 'settled'
  | 'failed'
  | 'interrupted';

export const CHILD_STREAM_PHASE_LABEL: Record<ChildStreamPhase, string> = {
  queued: 'Queued',
  starting: 'Starting',
  streaming: 'Streaming',
  awaiting_approval: 'Awaiting approval',
  settled: 'Done',
  failed: 'Failed',
  interrupted: 'Interrupted',
};

export interface ChildStreamSnapshot {
  key: string;
  phase: ChildStreamPhase;
  fidelity: StreamFidelity;
  step: string;
  preview: string;
  previewKind: 'markdown' | 'plain';
  live: boolean;
}

const TRIM_END_WHITESPACE = /\s/;
const TAIL_SCAN_WINDOWS = [256, 4096, 16384];

function trimmedEndIndex(text: string): number {
  let end = text.length;
  while (end > 0 && TRIM_END_WHITESPACE.test(text[end - 1])) end -= 1;
  return end;
}

function lastNewlinesBetween(text: string, start: number, end: number, count: number): number[] {
  const positions: number[] = [];
  let at = text.indexOf('\n', start);
  while (at !== -1 && at < end) {
    positions.push(at);
    if (positions.length > count) positions.shift();
    at = text.indexOf('\n', at + 1);
  }
  return positions;
}

// The whole text's line count, capped at the preview maximum, decides the
// per-line cap. Dense output is delimited in these tail windows; a huge nearly
// newline-free tail falls back to one forward scan rather than copying the
// whole line just to truncate it.
function lastNewlines(text: string, end: number, count: number): number[] {
  let scanStart = end;
  let tail: number[] = [];
  for (const size of TAIL_SCAN_WINDOWS) {
    scanStart = Math.max(0, end - size);
    tail = lastNewlinesBetween(text, scanStart, end, count);
    if (tail.length >= count || scanStart === 0) return tail;
  }
  return [...lastNewlinesBetween(text, 0, scanStart, count), ...tail].slice(-count);
}

function sliceBoundedLine(text: string, start: number, end: number, perLine: number): string {
  return text.slice(Math.max(start, end - perLine), end);
}

function sliceLineSuffixBefore(text: string, end: number, perLine: number): string {
  const windowStart = Math.max(0, end - perLine);
  let start = windowStart;
  let at = text.indexOf('\n', windowStart);
  while (at !== -1 && at < end) {
    start = at + 1;
    at = text.indexOf('\n', at + 1);
  }
  return text.slice(start, end);
}

export function boundChildStreamPreview(text: string): string {
  if (!text) return '';
  const end = trimmedEndIndex(text);
  if (end === 0) return '';
  const newlineCount = CHILD_STREAM_PREVIEW_MAX_LINES - 1;
  const newlines = lastNewlines(text, end, newlineCount);
  const perLine = Math.max(
    32,
    Math.floor((CHILD_STREAM_PREVIEW_MAX_CHARS - newlines.length) / (newlines.length + 1)),
  );
  if (newlines.length === 0) return sliceBoundedLine(text, 0, end, perLine);

  const firstLineEnd = newlines[0];
  const lines = [
    newlines.length === newlineCount
      ? sliceLineSuffixBefore(text, firstLineEnd, perLine)
      : sliceBoundedLine(text, 0, firstLineEnd, perLine),
  ];
  let lineStart = firstLineEnd + 1;
  for (let index = 1; index < newlines.length; index += 1) {
    const lineEnd = newlines[index];
    lines.push(sliceBoundedLine(text, lineStart, lineEnd, perLine));
    lineStart = lineEnd + 1;
  }
  lines.push(sliceBoundedLine(text, lineStart, end, perLine));
  return lines.join('\n');
}

export function childStreamPhase(input: {
  queued?: boolean;
  status?: ChildStatus;
  latestKind?: TranscriptEvent['kind'];
  isError?: boolean;
  hasOutput?: boolean;
  interruptReason?: string;
}): ChildStreamPhase {
  if (input.status === 'failed') return 'failed';
  if (input.queued) return 'queued';
  const failed = input.isError === true || input.latestKind === 'error';
  if (input.status === 'completed') {
    if (failed) return 'failed';
    if (input.interruptReason) return 'interrupted';
    return 'settled';
  }
  if (input.interruptReason && input.status !== 'running') return 'interrupted';
  if (failed && input.status !== 'running') return 'failed';
  if (input.status === 'paused') return 'awaiting_approval';
  if (input.status === 'running') return input.hasOutput ? 'streaming' : 'starting';
  return 'starting';
}

export function childStreamPhaseLabel(phase: ChildStreamPhase, fidelity: StreamFidelity): string {
  if (phase === 'streaming' && fidelity !== 'token') return 'Working';
  return CHILD_STREAM_PHASE_LABEL[phase];
}

export function sameChildStreamSnapshot(
  previous: ChildStreamSnapshot | undefined,
  next: ChildStreamSnapshot,
): boolean {
  if (previous === undefined) return false;
  if (previous === next) return true;
  return (
    previous.key === next.key &&
    previous.phase === next.phase &&
    previous.fidelity === next.fidelity &&
    previous.step === next.step &&
    previous.preview === next.preview &&
    previous.previewKind === next.previewKind &&
    previous.live === next.live
  );
}

export function reuseChildStreamSnapshotMap(
  previous: ReadonlyMap<string, ChildStreamSnapshot> | undefined,
  next: ReadonlyMap<string, ChildStreamSnapshot>,
): ReadonlyMap<string, ChildStreamSnapshot> {
  if (previous === undefined) return next;
  if (previous.size !== next.size) return next;
  for (const [key, snapshot] of next) {
    if (previous.get(key) !== snapshot) return next;
  }
  return previous;
}

function isTextLikeKind(kind: TranscriptEvent['kind'] | undefined): boolean {
  return kind === 'text' || kind === 'thinking' || kind === 'status';
}

function optionalText(value: string | undefined): string {
  return value ?? '';
}

function childStreamRawPreview(
  latest: ChildSessionActivity['latest'],
  polledPreview: string,
): string {
  if (!isTextLikeKind(latest?.kind)) return polledPreview;
  return optionalText(latest?.text);
}

function childStreamHasOutput(
  rawPreview: string,
  toolName: string | undefined,
  latestBody: string,
  polledPreview: string,
  polledPhase: string,
): boolean {
  return (
    rawPreview !== '' ||
    toolName !== undefined ||
    latestBody !== '' ||
    polledPreview !== '' ||
    polledPhase !== ''
  );
}

function childStreamPreviewKind(
  fidelity: StreamFidelity,
  phase: ChildStreamPhase,
  kind: TranscriptEvent['kind'] | undefined,
): ChildStreamSnapshot['previewKind'] {
  if (fidelity === 'token' && phase === 'streaming' && isTextLikeKind(kind)) return 'markdown';
  return 'plain';
}

function childStreamStep(input: {
  phase: ChildStreamPhase;
  fidelity: StreamFidelity;
  polledPhase: string;
  latestHead: string;
  toolName: string | undefined;
}): string {
  if (input.polledPhase !== '') return input.polledPhase;
  if (input.latestHead !== '') return input.latestHead;
  if (input.fidelity === 'tool' && input.toolName) return input.toolName;
  if (input.phase === 'streaming') return 'Working';
  return CHILD_STREAM_PHASE_LABEL[input.phase];
}

export function childStreamSnapshot(
  child: ChildSessionSummary,
  activity: ChildSessionActivity | undefined,
  interruptReason?: string,
): ChildStreamSnapshot {
  const latest = activity?.latest;
  const polled = child.activity;
  const latestMeta = childSessionLatest(latest);
  const latestBody = optionalText(latestMeta?.body);
  const polledPreview = optionalText(polled?.preview);
  const polledPhase = optionalText(polled?.phase);
  const rawPreview = childStreamRawPreview(latest, polledPreview);
  const fidelity = child.streamFidelity;
  const phase = childStreamPhase({
    queued: child.queued,
    // The child's own state-only status is authoritative. Activity derived from
    // the spawning tool must never settle a row: a Task call returning is the
    // launch acknowledging, not the agent finishing.
    status: child.status,
    latestKind: latest?.kind,
    isError: latest?.isError,
    hasOutput: childStreamHasOutput(
      rawPreview,
      latest?.toolName,
      latestBody,
      polledPreview,
      polledPhase,
    ),
    interruptReason,
  });
  const previewKind = childStreamPreviewKind(fidelity, phase, latest?.kind);
  return {
    key: childSessionKey(child),
    phase,
    fidelity,
    step: childStreamStep({
      phase,
      fidelity,
      polledPhase,
      latestHead: optionalText(latestMeta?.head),
      toolName: latest?.toolName,
    }),
    preview: boundChildStreamPreview(
      childStreamPreviewSource({
        fidelity,
        markdown: previewKind === 'markdown',
        rawPreview,
        latestBody,
        polledPreview,
        phase,
        prompt: optionalText(child.prompt),
      }),
    ),
    previewKind,
    live: phase === 'streaming' || phase === 'starting',
  };
}

function childStreamPreviewSource(input: {
  fidelity: StreamFidelity;
  markdown: boolean;
  rawPreview: string;
  latestBody: string;
  polledPreview: string;
  phase: ChildStreamPhase;
  prompt: string;
}): string {
  if (input.fidelity === 'token' && input.markdown) return input.rawPreview;
  if (input.fidelity === 'state') {
    if (input.polledPreview !== '') return input.polledPreview;
    if (input.latestBody !== '') return input.latestBody;
    if (input.phase === 'starting') return input.prompt;
    return '';
  }
  if (input.latestBody !== '') return input.latestBody;
  if (input.polledPreview !== '') return input.polledPreview;
  if (input.phase === 'starting') return input.prompt;
  return '';
}

interface CachedChildStreamProjection {
  interruptReason: string | undefined;
  snapshot: ChildStreamSnapshot;
}

const NO_CHILD_STREAM_ACTIVITY = {};
const childStreamProjectionCache = new WeakMap<
  ChildSessionSummary,
  WeakMap<object, CachedChildStreamProjection>
>();

// Child summaries and activity objects are immutable store values. Keying
// both levels weakly avoids pinning either input after the store replaces it.
function cachedChildStreamSnapshot(
  child: ChildSessionSummary,
  activity: ChildSessionActivity | undefined,
  interruptReason: string | undefined,
): ChildStreamSnapshot {
  const activityKey = activity ?? NO_CHILD_STREAM_ACTIVITY;
  let projections = childStreamProjectionCache.get(child);
  const cached = projections?.get(activityKey);
  if (cached !== undefined && cached.interruptReason === interruptReason) return cached.snapshot;
  const snapshot = childStreamSnapshot(child, activity, interruptReason);
  if (!projections) {
    projections = new WeakMap();
    childStreamProjectionCache.set(child, projections);
  }
  projections.set(activityKey, { interruptReason, snapshot });
  return snapshot;
}

export function projectChildStreamSnapshots(
  children: readonly ChildSessionSummary[],
  activityFor: (child: ChildSessionSummary) => ChildSessionActivity | undefined,
  interruptReason?: string,
  previous?: ReadonlyMap<string, ChildStreamSnapshot>,
): ReadonlyMap<string, ChildStreamSnapshot> {
  const next = new Map<string, ChildStreamSnapshot>();
  for (const child of children) {
    const activity = activityFor(child);
    const snapshot = cachedChildStreamSnapshot(child, activity, interruptReason);
    const prior = previous?.get(snapshot.key);
    next.set(snapshot.key, sameChildStreamSnapshot(prior, snapshot) && prior ? prior : snapshot);
  }
  return reuseChildStreamSnapshotMap(previous, next);
}

export function childStreamSnapshotsAreLive(
  snapshots: ReadonlyMap<string, ChildStreamSnapshot>,
): boolean {
  for (const snapshot of snapshots.values()) {
    if (snapshot.live || snapshot.phase === 'queued') return true;
  }
  return false;
}
