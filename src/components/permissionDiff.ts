import { extractFileChange, type FileChange } from '../lib/diff';

export type PermissionDiff = { kind: 'parsed'; change: FileChange } | { kind: 'raw'; text: string };

// Header lines that create, delete, rename or copy a file. The line preview
// draws only content, so any of them means the preview would hide what is asked.
const FILE_OPERATION =
  /^(?:\*\*\* (?:Add|Delete) File:|\*\*\* Move to(?: File)?:|(?:deleted|new) file mode|(?:rename|copy) (?:from|to) |--- \/dev\/null|\+\+\+ \/dev\/null)/;

function headerPath(raw: string): string {
  return raw.split('\t')[0].trim();
}

/**
 * The paths a patch's file headers name, or null when it creates, deletes,
 * renames or copies a file, or has more than one file section. Like the diff
 * parser, a unified hunk's own line counts decide which lines are content, so
 * an added "--- x" line is never read as a header.
 */
function editedPaths(text: string): Set<string> | null {
  const paths = new Set<string>();
  const sections = { star: 0, diff: 0, plus: 0 };
  let owed = 0;
  for (const line of text.split('\n')) {
    // The preview drops "\ No newline at end of file", which may be the whole change.
    if (line.startsWith('\\')) return null;
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      const [, oldLines = '1', newLines = '1'] = hunk;
      owed = Number(oldLines) + Number(newLines);
      continue;
    }
    if (line.startsWith('@@')) {
      owed = Infinity;
      continue;
    }
    const header = line.startsWith('*** ') || line.startsWith('diff ');
    if (header) owed = 0;
    if (owed > 0) {
      owed = Math.max(0, owed - (line.startsWith('+') || line.startsWith('-') ? 1 : 2));
      continue;
    }
    if (FILE_OPERATION.test(line)) return null;
    const update = /^\*\*\* Update File:\s*(.+)$/.exec(line);
    const git = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    const side = /^(?:---|\+\+\+) (.+)$/.exec(line);
    if (update) {
      sections.star++;
      paths.add(headerPath(update[1]));
    } else if (line.startsWith('diff ')) {
      sections.diff++;
      if (git) [git[1], git[2]].forEach((path) => paths.add(headerPath(path)));
    } else if (side) {
      if (line.startsWith('+')) sections.plus++;
      // Only a unified diff's sides carry the a/ and b/ prefixes.
      paths.add(headerPath(side[1]).replace(/^[ab]\//, ''));
    }
  }
  if (paths.size > 1 || Object.values(sections).some((count) => count > 1)) return null;
  return paths;
}

/**
 * How a permission card shows the change it asks about. The line preview is
 * used only when it shows all of it: one file, edited in place, and the file
 * the card names. Anything else is shown exactly as the agent wrote it, so
 * allowing it never agrees to an operation the card did not show.
 */
export function permissionDiff(diff: string | undefined, detail: string): PermissionDiff | null {
  // Whitespace is kept as written: a trailing space can be the change.
  if (!diff?.trim()) return null;
  const raw: PermissionDiff = { kind: 'raw', text: diff };
  const paths = editedPaths(diff);
  if (!paths) return raw;
  for (const path of paths) if (detail !== path && !detail.endsWith(`/${path}`)) return raw;
  const change = extractFileChange('apply_patch', diff);
  return change ? { kind: 'parsed', change } : raw;
}
