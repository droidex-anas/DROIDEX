import {
  canonicalEditFileChange,
  lazyFileChange,
  lineCount,
  type DiffCounts,
} from './fileChangeMaterialization';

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

const EDIT_TOOLS = [
  'edit',
  'multiedit',
  'multi_edit',
  'str_replace',
  'apply_patch',
  'create',
  'write',
];

export function isEditTool(name: string | undefined): boolean {
  const lower = name?.toLowerCase() ?? '';
  return (
    EDIT_TOOLS.some((t) => lower === t) ||
    lower.includes('edit') ||
    lower.includes('patch') ||
    lower.includes('write') ||
    lower.includes('str_replace')
  );
}

function firstString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string') return v;
  }
  return undefined;
}

function commonLinePrefix(a: readonly string[], b: readonly string[]): number {
  let count = 0;
  while (count < a.length && count < b.length && a[count] === b[count]) count += 1;
  return count;
}

function commonLineSuffix(a: readonly string[], b: readonly string[], prefix: number): number {
  let count = 0;
  while (
    count < a.length - prefix &&
    count < b.length - prefix &&
    a[a.length - 1 - count] === b[b.length - 1 - count]
  ) {
    count += 1;
  }
  return count;
}

function trimmedLineCores(oldStr: string, newStr: string) {
  const a = oldStr.split('\n');
  const b = newStr.split('\n');
  const prefix = commonLinePrefix(a, b);
  const suffix = commonLineSuffix(a, b, prefix);
  return {
    a,
    prefix,
    suffix,
    coreA: a.slice(prefix, a.length - suffix),
    coreB: b.slice(prefix, b.length - suffix),
  };
}

function pushLines(ops: DiffOp[], type: DiffOpType, lines: readonly string[]): void {
  for (const text of lines) ops.push({ type, text });
}

// Line-level LCS diff. Shared edges are trimmed before the quadratic core:
// ordinary one-line edits in large files stay proportional to the changed
// region instead of the whole file. Guarded against very large inputs.
function lineDiff(oldStr: string, newStr: string): DiffOp[] {
  const { a, prefix, suffix, coreA, coreB } = trimmedLineCores(oldStr, newStr);
  const n = coreA.length;
  const m = coreB.length;
  const ops: DiffOp[] = [];
  pushLines(ops, 'ctx', a.slice(0, prefix));
  if (n * m > 250_000) {
    pushLines(ops, 'del', coreA);
    pushLines(ops, 'add', coreB);
    pushLines(ops, 'ctx', a.slice(a.length - suffix));
    return ops;
  }
  const dp = Array.from({ length: n + 1 }, () => Array.from({ length: m + 1 }, () => 0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] =
        coreA[i] === coreB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (coreA[i] === coreB[j]) {
      ops.push({ type: 'ctx', text: coreA[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'del', text: coreA[i] });
      i++;
    } else {
      ops.push({ type: 'add', text: coreB[j] });
      j++;
    }
  }
  while (i < n) ops.push({ type: 'del', text: coreA[i++] });
  while (j < m) ops.push({ type: 'add', text: coreB[j++] });
  pushLines(ops, 'ctx', a.slice(a.length - suffix));
  return ops;
}

// The counts in a row header are exact LCS counts, but they do not need the
// diff body. The rolling rows keep memory linear; the body still computes only
// when a user expands the change.
function lineDiffCounts(oldStr: string, newStr: string): DiffCounts {
  const { coreA, coreB } = trimmedLineCores(oldStr, newStr);
  const n = coreA.length;
  const m = coreB.length;
  if (n * m > 250_000) return { added: m, removed: n };
  let previous = new Array<number>(m + 1).fill(0);
  let current = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i += 1) {
    current[0] = 0;
    for (let j = 1; j <= m; j += 1) {
      current[j] =
        coreA[i - 1] === coreB[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
    }
    [previous, current] = [current, previous];
  }
  const common = previous[m];
  return { added: m - common, removed: n - common };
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
// The visitor returns false to stop early, so the emptiness scan does not
// allocate or walk past the first real change.
function eachPatchLine(patch: string, visit: (line: string) => boolean): void {
  let start = 0;
  // A patch ends with a newline; the empty string after it is not a line.
  const end = patch.endsWith('\n') ? patch.length - 1 : patch.length;
  while (start < end) {
    const newline = patch.indexOf('\n', start);
    const stop = newline === -1 || newline > end ? end : newline;
    if (!visit(patch.slice(start, stop))) return;
    start = stop + 1;
  }
}

function eachPatchOp(patch: string, visit: (op: DiffOp) => boolean): void {
  let owed = 0;
  eachPatchLine(patch, (line) => {
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      // A count left out is one line.
      const [, oldLines = '1', newLines = '1'] = hunk;
      owed = Number(oldLines) + Number(newLines);
      return true;
    }
    if (line.startsWith('@@')) {
      owed = Infinity;
      return true;
    }
    if (line.startsWith('*** ') || line.startsWith('diff ')) {
      // An added file's lines follow its apply_patch header without a hunk.
      owed = line.startsWith('*** Add File:') ? Infinity : 0;
      return true;
    }
    if (line.startsWith('\\')) return true; // "\ No newline at end of file"
    if (owed === 0 && /^(index |\+\+\+ |--- )/.test(line)) return true;
    const op: DiffOp = line.startsWith('+')
      ? { type: 'add', text: line.slice(1) }
      : line.startsWith('-')
        ? { type: 'del', text: line.slice(1) }
        : { type: 'ctx', text: line.startsWith(' ') ? line.slice(1) : line };
    if (!visit(op)) return false;
    // A context line is one old line and one new one.
    owed = Math.max(0, owed - (op.type === 'ctx' ? 2 : 1));
    return true;
  });
}

function parsePatch(patch: string): DiffOp[] {
  const ops: DiffOp[] = [];
  eachPatchOp(patch, (op) => {
    ops.push(op);
    return true;
  });
  return ops;
}

function patchHasChanges(patch: string): boolean {
  let changed = false;
  eachPatchOp(patch, (op) => {
    changed = op.type !== 'ctx';
    return !changed;
  });
  return changed;
}

function patchCounts(patch: string): DiffCounts {
  let added = 0;
  let removed = 0;
  eachPatchOp(patch, (op) => {
    if (op.type === 'add') added++;
    else if (op.type === 'del') removed++;
    return true;
  });
  return { added, removed };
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

  const patch =
    firstString(a, ['patch', 'diff', 'input']) ?? (typeof args === 'string' ? args : undefined);
  if (patch && /(^|\n)[+-]/.test(patch)) {
    if (!patchHasChanges(patch)) return null;
    return lazyFileChange(
      argPath ?? pathFromPatch(patch) ?? 'file',
      'patch',
      () => parsePatch(patch),
      () => patchCounts(patch),
    );
  }

  const path = argPath ?? 'file';

  if (Array.isArray(a.edits)) {
    const pairs = (a.edits as Record<string, unknown>[]).map(
      (e) =>
        [
          firstString(e, ['old_string', 'old_str', 'oldText', 'old']) ?? '',
          firstString(e, ['new_string', 'new_str', 'newText', 'new']) ?? '',
        ] as const,
    );
    // A diff of identical strings is all context lines, which `finalize` drops:
    // the emptiness check is exact without running the LCS.
    if (pairs.every(([oldText, newText]) => oldText === newText)) return null;
    return lazyFileChange(
      path,
      'edit',
      () => pairs.flatMap(([oldText, newText]) => lineDiff(oldText, newText)),
      () =>
        pairs.reduce(
          (total, [oldText, newText]) => {
            const counts = lineDiffCounts(oldText, newText);
            return {
              added: total.added + counts.added,
              removed: total.removed + counts.removed,
            };
          },
          { added: 0, removed: 0 },
        ),
    );
  }

  const oldS = firstString(a, ['old_string', 'old_str', 'oldText', 'old']);
  const newS = firstString(a, ['new_string', 'new_str', 'newText', 'new']);
  if (oldS !== undefined || newS !== undefined) {
    const oldText = oldS ?? '';
    const newText = newS ?? '';
    if (oldText === newText) return null;
    return canonicalEditFileChange(path, oldText, newText, () =>
      lazyFileChange(
        path,
        'edit',
        () => lineDiff(oldText, newText),
        () => lineDiffCounts(oldText, newText),
      ),
    );
  }

  const content = firstString(a, ['content', 'contents', 'text']);
  if (content !== undefined)
    return lazyFileChange(
      path,
      'create',
      // One add per line, so a create is never empty — not even for "".
      () => content.split('\n').map((t) => ({ type: 'add' as const, text: t })),
      () => ({ added: lineCount(content), removed: 0 }),
    );

  return null;
}
