import type { DiffOp, FileChange } from './diff';

export interface DiffCounts {
  added: number;
  removed: number;
}

// Derived diff rows are a cache, not part of the transcript. A visible diff
// can be many times larger than its source strings, so materialized entries
// share one byte-weighted LRU; an evicted change recomputes on its next read.
// The input strings are already retained by their transcript event, so keeping
// the computer does not duplicate them, while the derived ops stay bounded.
export const DIFF_MATERIALIZATION_BYTE_BUDGET = 2 * 1024 * 1024;
const DIFF_MATERIALIZATION_ENTRY_LIMIT = 64;
const DIFF_OP_OVERHEAD_BYTES = 32;
const DIFF_ENTRY_OVERHEAD_BYTES = 256;

interface MaterializedDiff {
  ops: DiffOp[];
  added: number;
  removed: number;
  weightBytes: number;
}

const materializedDiffs = new Map<FileChange, MaterializedDiff>();
let materializedDiffBytes = 0;

function diffWeight(ops: DiffOp[]): number {
  let weight = DIFF_ENTRY_OVERHEAD_BYTES;
  for (const op of ops) weight += DIFF_OP_OVERHEAD_BYTES + op.text.length * 2;
  return weight;
}

function cacheMaterializedDiff(change: FileChange, resolved: MaterializedDiff): void {
  if (resolved.weightBytes > DIFF_MATERIALIZATION_BYTE_BUDGET) return;
  materializedDiffs.set(change, resolved);
  materializedDiffBytes += resolved.weightBytes;
  while (
    materializedDiffBytes > DIFF_MATERIALIZATION_BYTE_BUDGET ||
    materializedDiffs.size > DIFF_MATERIALIZATION_ENTRY_LIMIT
  ) {
    const oldest = materializedDiffs.keys().next().value;
    if (oldest === undefined) break;
    materializedDiffBytes -= materializedDiffs.get(oldest)?.weightBytes ?? 0;
    materializedDiffs.delete(oldest);
  }
}

function countOps(ops: readonly DiffOp[]): DiffCounts {
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === 'add') added++;
    else if (op.type === 'del') removed++;
  }
  return { added, removed };
}

// A change whose diff lines are computed on first access. Counts have their
// own cheaper computation, so a collapsed row header never allocates the body
// just to say how many lines changed. Expanded bodies share the bounded LRU.
export function lazyFileChange(
  path: string,
  verb: FileChange['verb'],
  computeOps: () => DiffOp[],
  computeCounts: () => DiffCounts,
): FileChange {
  const change = {} as FileChange;
  let counts: DiffCounts | undefined;
  const materialize = (): MaterializedDiff => {
    const hit = materializedDiffs.get(change);
    if (hit) {
      materializedDiffs.delete(change);
      materializedDiffs.set(change, hit);
      return hit;
    }
    const ops = computeOps();
    const resolvedCounts = counts ?? countOps(ops);
    counts ??= resolvedCounts;
    const resolved = {
      ops,
      added: resolvedCounts.added,
      removed: resolvedCounts.removed,
      weightBytes: diffWeight(ops),
    };
    cacheMaterializedDiff(change, resolved);
    return resolved;
  };
  const readCounts = (): DiffCounts => {
    const hit = materializedDiffs.get(change);
    if (hit) return hit;
    counts ??= computeCounts();
    return counts;
  };
  change.path = path;
  change.verb = verb;
  Object.defineProperties(change, {
    ops: { get: () => materialize().ops, enumerable: true },
    added: { get: () => readCounts().added, enumerable: true },
    removed: { get: () => readCounts().removed, enumerable: true },
  });
  return change;
}

export function resetFileChangeMaterializationCacheForTest(): void {
  materializedDiffs.clear();
  materializedDiffBytes = 0;
  resetSemanticEditCacheForTest();
}

export function lineCount(text: string): number {
  let count = 1;
  let index = text.indexOf('\n');
  while (index !== -1) {
    count += 1;
    index = text.indexOf('\n', index + 1);
  }
  return count;
}

// Streaming tool-input snapshots replace their args object even when the edit
// strings are unchanged. Equality for strings is by value, so nesting plain
// Maps canonicalizes those snapshots without joining or copying large inputs.
// The cache is bounded for the released-transcript case; while the transcript
// is live its events already retain the same strings.
const SEMANTIC_EDIT_CACHE_BYTE_BUDGET = 2 * 1024 * 1024;
const SEMANTIC_EDIT_CACHE_ENTRY_LIMIT = 128;

interface SemanticEditEntry {
  token: object;
  path: string;
  oldText: string;
  newText: string;
  weightBytes: number;
  change: FileChange;
}

const semanticEdits = new Map<string, Map<string, Map<string, SemanticEditEntry>>>();
const semanticEditLru = new Map<object, SemanticEditEntry>();
let semanticEditBytes = 0;

function semanticEditWeight(path: string, oldText: string, newText: string): number {
  return 512 + (path.length + oldText.length + newText.length) * 2;
}

function removeSemanticEdit(entry: SemanticEditEntry): void {
  const byPath = semanticEdits.get(entry.path);
  const byOld = byPath?.get(entry.oldText);
  byOld?.delete(entry.newText);
  if (byOld?.size === 0) byPath?.delete(entry.oldText);
  if (byPath?.size === 0) semanticEdits.delete(entry.path);
  semanticEditLru.delete(entry.token);
  semanticEditBytes -= entry.weightBytes;
}

export function canonicalEditFileChange(
  path: string,
  oldText: string,
  newText: string,
  createChange: () => FileChange,
): FileChange {
  const hit = semanticEdits.get(path)?.get(oldText)?.get(newText);
  if (hit) {
    semanticEditLru.delete(hit.token);
    semanticEditLru.set(hit.token, hit);
    return hit.change;
  }
  const change = createChange();
  const weightBytes = semanticEditWeight(path, oldText, newText);
  if (weightBytes > SEMANTIC_EDIT_CACHE_BYTE_BUDGET) return change;
  const token = {};
  const entry = { token, path, oldText, newText, weightBytes, change };
  let byPath = semanticEdits.get(path);
  if (!byPath) {
    byPath = new Map();
    semanticEdits.set(path, byPath);
  }
  let byOld = byPath.get(oldText);
  if (!byOld) {
    byOld = new Map();
    byPath.set(oldText, byOld);
  }
  byOld.set(newText, entry);
  semanticEditLru.set(token, entry);
  semanticEditBytes += weightBytes;
  while (
    semanticEditBytes > SEMANTIC_EDIT_CACHE_BYTE_BUDGET ||
    semanticEditLru.size > SEMANTIC_EDIT_CACHE_ENTRY_LIMIT
  ) {
    const oldest = semanticEditLru.keys().next().value;
    if (oldest === undefined) break;
    const entry = semanticEditLru.get(oldest);
    if (entry) removeSemanticEdit(entry);
  }
  return change;
}

function resetSemanticEditCacheForTest(): void {
  semanticEdits.clear();
  semanticEditLru.clear();
  semanticEditBytes = 0;
}
