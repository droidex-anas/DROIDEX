type DiffOpType = 'add' | 'del' | 'ctx';
export interface DiffOp {
  type: DiffOpType;
  text: string;
}
export interface FileChange {
  path: string;
  verb: 'edit' | 'create' | 'patch';
  ops: DiffOp[];
  added: number;
  removed: number;
}

export const MAX_DIFF_CARDS_PER_COMMIT = 50;

export function nextDiffCardCount(currentCount: number, totalCount: number): number {
  return Math.min(totalCount, currentCount + MAX_DIFF_CARDS_PER_COMMIT);
}

export interface DiffDisclosureState {
  revealedCount: number;
  mountedCount: number;
}

function minimumDiffCardCount(totalCount: number): number {
  return Math.min(totalCount, MAX_DIFF_CARDS_PER_COMMIT);
}

function revealedDiffCardCount(state: DiffDisclosureState, totalCount: number): number {
  return Math.min(totalCount, Math.max(state.revealedCount, minimumDiffCardCount(totalCount)));
}

export function createDiffDisclosure(totalCount: number): DiffDisclosureState {
  const count = minimumDiffCardCount(totalCount);
  return { revealedCount: count, mountedCount: count };
}

export function reopenDiffDisclosure(
  state: DiffDisclosureState,
  totalCount: number,
): DiffDisclosureState {
  const revealedCount = revealedDiffCardCount(state, totalCount);
  return {
    revealedCount,
    mountedCount: Math.min(revealedCount, MAX_DIFF_CARDS_PER_COMMIT),
  };
}

export function revealNextDiffCards(
  state: DiffDisclosureState,
  totalCount: number,
): DiffDisclosureState {
  return {
    revealedCount: nextDiffCardCount(revealedDiffCardCount(state, totalCount), totalCount),
    mountedCount: Math.min(state.mountedCount, totalCount),
  };
}

export function mountNextRevealedDiffCards(
  state: DiffDisclosureState,
  totalCount: number,
): DiffDisclosureState {
  const revealedCount = revealedDiffCardCount(state, totalCount);
  return {
    revealedCount,
    mountedCount: nextDiffCardCount(Math.min(state.mountedCount, revealedCount), revealedCount),
  };
}

export function isEditTool(name: string | undefined): boolean {
  const lower = name?.toLowerCase() ?? '';
  return (
    lower === 'create' ||
    ['edit', 'patch', 'write', 'str_replace'].some((part) => lower.includes(part))
  );
}

function firstString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string') return v;
  }
  return undefined;
}

// A file on Windows can end its lines with CRLF where the edit says LF, which is
// not a change to show.
function firstText(obj: Record<string, unknown>, keys: string[]): string | undefined {
  return firstString(obj, keys)?.replaceAll('\r\n', '\n');
}

// Line-level LCS diff. Guarded against very large inputs. The matrix stays
// flat: at the guard's upper end nested arrays allocate thousands of row
// objects and several times more memory than the one typed array here.
function lineDiff(oldStr: string, newStr: string): DiffOp[] {
  const a = oldStr.split('\n');
  const b = newStr.split('\n');
  const n = a.length;
  const m = b.length;
  if (n * m > 250_000) {
    return [
      ...a.map((t) => ({ type: 'del' as const, text: t })),
      ...b.map((t) => ({ type: 'add' as const, text: t })),
    ];
  }
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    const row = i * width;
    const nextRow = (i + 1) * width;
    for (let j = m - 1; j >= 0; j--) {
      dp[row + j] =
        a[i] === b[j] ? dp[nextRow + j + 1] + 1 : Math.max(dp[nextRow + j], dp[row + j + 1]);
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'ctx', text: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      ops.push({ type: 'del', text: a[i] });
      i++;
    } else {
      ops.push({ type: 'add', text: b[j] });
      j++;
    }
  }
  while (i < n) ops.push({ type: 'del', text: a[i++] });
  while (j < m) ops.push({ type: 'add', text: b[j++] });
  return ops;
}

// Counts need only the LCS length, not the exact op ordering. Keeping two
// rows and trimming equal edges avoids the matrix and most cells for a small
// edit inside a large string. The fallback threshold applies to the original
// inputs so it preserves lineDiff's all-add/all-delete contract.
function lineDiffCounts(oldStr: string, newStr: string): { added: number; removed: number } {
  const a = oldStr.split('\n');
  const b = newStr.split('\n');
  const n = a.length;
  const m = b.length;
  if (n * m > 250_000) return { added: m, removed: n };

  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix])
    suffix++;
  const innerN = n - prefix - suffix;
  const innerM = m - prefix - suffix;
  let previous = new Uint32Array(innerM + 1);
  let current = new Uint32Array(innerM + 1);
  for (let i = 1; i <= innerN; i++) {
    for (let j = 1; j <= innerM; j++) {
      current[j] =
        a[prefix + i - 1] === b[prefix + j - 1]
          ? previous[j - 1] + 1
          : Math.max(previous[j], current[j - 1]);
    }
    const swap = previous;
    previous = current;
    current = swap.fill(0);
  }
  const lcs = prefix + suffix + previous[innerM];
  return { added: m - lcs, removed: n - lcs };
}

// apply_patch / unified-diff bodies carry the file path in their header lines
// (`*** Update File: x`, `+++ b/x`), which the arg keys don't expose. Recover it
// so edits show the real filename instead of the generic "file" fallback.
function pathFromPatch(patch: string): string | undefined {
  // Prefer the new-file path (`+++ b/x`); fall back to the old-file path
  // (`--- a/x`) for delete-only diffs where the new side is `/dev/null`.
  let fromOld: string | undefined;
  for (const line of patch.split('\n')) {
    const star = /^\*\*\* (?:Update|Add|Delete|Move to) File:\s*(.+?)\s*$/.exec(line);
    if (star) return star[1];
    const plus = /^\+\+\+ (?:[ab]\/)?(.+?)\s*$/.exec(line);
    if (plus && plus[1] !== '/dev/null') return plus[1];
    const minus = /^--- (?:[ab]\/)?(.+?)\s*$/.exec(line);
    if (minus && minus[1] !== '/dev/null' && fromOld === undefined) fromOld = minus[1];
  }
  return fromOld;
}

// Header lines name files and hunks; every other line is content. A unified
// hunk says how many old and new lines it holds, and until they are read no
// line is a header: an added "++i" arrives as "+++i" and a removed "-- x" as
// "--- x". An apply_patch hunk gives no count and runs to the next file.
function parsePatch(patch: string): DiffOp[] {
  const ops: DiffOp[] = [];
  let owed = 0;
  // A patch ends with a newline; the empty string after it is not a line.
  for (const line of patch.replace(/\n$/, '').split('\n')) {
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      // A count left out is one line.
      const [, oldLines = '1', newLines = '1'] = hunk;
      owed = Number(oldLines) + Number(newLines);
      continue;
    }
    if (line.startsWith('@@')) {
      owed = Infinity;
      continue;
    }
    if (line.startsWith('*** ') || line.startsWith('diff ')) {
      // An added file's lines follow its apply_patch header without a hunk.
      owed = line.startsWith('*** Add File:') ? Infinity : 0;
      continue;
    }
    if (line.startsWith('\\')) continue; // "\ No newline at end of file"
    if (owed === 0 && /^(index |\+\+\+ |--- )/.test(line)) continue;
    if (line.startsWith('+')) ops.push({ type: 'add', text: line.slice(1) });
    else if (line.startsWith('-')) ops.push({ type: 'del', text: line.slice(1) });
    else ops.push({ type: 'ctx', text: line.startsWith(' ') ? line.slice(1) : line });
    // A context line is one old line and one new one.
    owed = Math.max(0, owed - (line.startsWith('+') || line.startsWith('-') ? 1 : 2));
  }
  return ops;
}

// Extraction is cached on the tool-args object: transcript events are immutable
// once ingested (the store replaces growing snapshots instead of mutating), so
// one args object always yields the same change. The feed scans each edit
// several times per projection and re-projects on every update, and this makes
// every repeat free. WeakMap entries die with the transcript events that carry
// them, so the cache never retains a released window.
// The result depends only on the args, never on which edit tool name was used.
const fileChangeCache = new WeakMap<object, FileChange | null>();

export function extractFileChange(toolName?: string, args?: unknown): FileChange | null {
  if (!toolName) return null;
  if (!isEditTool(toolName)) return null;
  if (!args || typeof args !== 'object') return computeFileChange(args);
  const cached = fileChangeCache.get(args);
  if (cached !== undefined) return cached;
  const extracted = computeFileChange(args);
  fileChangeCache.set(args, extracted);
  return extracted;
}

// A change whose diff lines are computed on first access and memoized, so
// projecting a feed never pays the quadratic LCS cost for edits whose cards
// are never mounted or opened. The computation inputs are resolved strings
// captured at extraction time — exactly what an eager diff would have used —
// and they are released once the ops exist.
function lazyFileChange(
  path: string,
  verb: FileChange['verb'],
  computeOps: () => DiffOp[],
  computeCounts: () => { added: number; removed: number },
): FileChange {
  interface Counts {
    added: number;
    removed: number;
  }
  type State =
    | { kind: 'pending'; computeOps: () => DiffOp[]; computeCounts: () => Counts }
    | { kind: 'counted'; computeOps: () => DiffOp[]; counts: Counts }
    | { kind: 'resolved'; ops: DiffOp[]; counts: Counts };
  let state: State = { kind: 'pending', computeOps, computeCounts };
  const countOps = (resolved: DiffOp[]): Counts => {
    let added = 0;
    let removed = 0;
    for (const op of resolved) {
      if (op.type === 'add') added++;
      else if (op.type === 'del') removed++;
    }
    return { added, removed };
  };
  const materializeOps = (): DiffOp[] => {
    if (state.kind === 'resolved') return state.ops;
    const resolveOps = state.computeOps;
    const priorCounts = state.kind === 'counted' ? state.counts : undefined;
    const ops = resolveOps();
    state = { kind: 'resolved', ops, counts: priorCounts ?? countOps(ops) };
    return ops;
  };
  const materializeCounts = (): Counts => {
    if (state.kind !== 'pending') return state.counts;
    const counts = state.computeCounts();
    state = { kind: 'counted', computeOps: state.computeOps, counts };
    return counts;
  };
  return {
    path,
    verb,
    get ops() {
      return materializeOps();
    },
    get added() {
      return materializeCounts().added;
    },
    get removed() {
      return materializeCounts().removed;
    },
  };
}

function computeFileChange(args: unknown): FileChange | null {
  const a: Record<string, unknown> =
    args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const argPath = firstString(a, [
    'path',
    'file_path',
    'filePath',
    'file',
    'target_file',
    'filename',
  ]);

  const patch = firstText(typeof args === 'string' ? { patch: args } : a, [
    'patch',
    'diff',
    'input',
  ]);
  if (patch && /(^|\n)[+-]/.test(patch)) {
    const ops = parsePatch(patch);
    return finalize(argPath ?? pathFromPatch(patch) ?? 'file', 'patch', ops);
  }

  const path = argPath ?? 'file';

  if (Array.isArray(a.edits)) {
    const pairs = (a.edits as Record<string, unknown>[]).map(
      (e) =>
        [
          firstText(e, ['old_string', 'old_str', 'oldText', 'old']) ?? '',
          firstText(e, ['new_string', 'new_str', 'newText', 'new']) ?? '',
        ] as const,
    );
    // A diff of identical strings is all context lines, which `finalize` drops:
    // the emptiness check is exact without running the LCS.
    if (pairs.every(([oldText, newText]) => oldText === newText)) return null;
    return lazyFileChange(
      path,
      'edit',
      () => pairs.flatMap(([oldText, newText]) => lineDiff(oldText, newText)),
      () => {
        let added = 0;
        let removed = 0;
        for (const [oldText, newText] of pairs) {
          const counts = lineDiffCounts(oldText, newText);
          added += counts.added;
          removed += counts.removed;
        }
        return { added, removed };
      },
    );
  }

  const oldS = firstText(a, ['old_string', 'old_str', 'oldText', 'old']);
  const newS = firstText(a, ['new_string', 'new_str', 'newText', 'new']);
  if (oldS !== undefined || newS !== undefined) {
    const oldText = oldS ?? '';
    const newText = newS ?? '';
    if (oldText === newText) return null;
    return lazyFileChange(
      path,
      'edit',
      () => lineDiff(oldText, newText),
      () => lineDiffCounts(oldText, newText),
    );
  }

  const content = firstText(a, ['content', 'contents', 'text']);
  if (content !== undefined)
    return lazyFileChange(
      path,
      'create',
      // One add per line, so a create is never empty — not even for "".
      () => content.split('\n').map((t) => ({ type: 'add' as const, text: t })),
      () => ({ added: content.split('\n').length, removed: 0 }),
    );

  return null;
}

function finalize(path: string, verb: FileChange['verb'], ops: DiffOp[]): FileChange | null {
  const added = ops.filter((o) => o.type === 'add').length;
  const removed = ops.filter((o) => o.type === 'del').length;
  if (added === 0 && removed === 0) return null;
  return { path, verb, ops, added, removed };
}
