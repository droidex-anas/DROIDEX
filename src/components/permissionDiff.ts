import { extractFileChange, type FileChange } from '../lib/diff';

export type PermissionDiff = { kind: 'parsed'; change: FileChange } | { kind: 'raw'; text: string };

// Deletes and renames carry their meaning in header lines the preview drops.
const FILE_OPERATION =
  /^(?:\*\*\* Delete File:|\*\*\* Move to(?: File)?:|deleted file mode|rename from |rename to |\+\+\+ \/dev\/null)/m;
const FILE_HEADER = /^(?:\*\*\* (?:Update|Add) File:|\+\+\+ |--- )/m;

function count(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/**
 * How a permission card shows the change it asks about. The line preview is
 * used only when it shows all of it: one file, edited in place, and the file
 * the card names. Anything else is shown exactly as the agent wrote it, so
 * allowing it never agrees to an operation the card did not show.
 */
export function permissionDiff(diff: string | undefined, detail: string): PermissionDiff | null {
  const text = diff?.trim();
  if (!text) return null;
  const raw: PermissionDiff = { kind: 'raw', text };
  if (FILE_OPERATION.test(text)) return raw;
  if (
    count(text, /^\*\*\* (?:Update|Add|Delete|Move to)\b/gm) > 1 ||
    count(text, /^diff /gm) > 1 ||
    count(text, /^\+\+\+ /gm) > 1
  )
    return raw;
  const change = extractFileChange('apply_patch', text);
  if (!change) return raw;
  if (FILE_HEADER.test(text) && !(detail === change.path || detail.endsWith(`/${change.path}`)))
    return raw;
  return { kind: 'parsed', change };
}
