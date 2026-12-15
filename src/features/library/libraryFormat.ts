import {
  File,
  FileText,
  GitPullRequest,
  DesignCanvasFilled,
  Picture,
  Table,
  type IconComponent,
} from '@droidex/icons';
import type {
  ArtifactKind,
  ArtifactRecord,
  LibraryHarnessKey,
  MemoryImportCategory,
  MemoryScope,
} from '@droidex/protocol';

interface ArtifactKindMeta {
  label: string;
  plural: string;
  icon: IconComponent;
}

export function isWorkbook(ext: string): boolean {
  return /^\.xlsx?$/i.test(ext);
}

export const ARTIFACT_KIND_META: Record<ArtifactKind, ArtifactKindMeta> = {
  doc: { label: 'Doc', plural: 'Docs', icon: FileText },
  table: { label: 'Sheet', plural: 'Sheets', icon: Table },
  image: { label: 'Image', plural: 'Images', icon: Picture },
  design: { label: 'Design', plural: 'Designs', icon: DesignCanvasFilled },
  file: { label: 'File', plural: 'Files', icon: File },
  change: { label: 'Change', plural: 'Changes', icon: GitPullRequest },
};

export const MEMORY_SCOPE_META: Record<MemoryScope, { label: string; description: string }> = {
  preference: {
    label: 'Preference',
    description: 'Applies across every workspace and harness.',
  },
  workspace: {
    label: 'Workspace',
    description: 'Applies only inside a specific repository or folder.',
  },
  team: {
    label: 'Team',
    description: 'Shared across threads in one DROIDEX project/team.',
  },
  profile: {
    label: 'Profile',
    description: 'Personal context about you — gated unless needed.',
  },
};

export const HARNESS_SWITCH_INFO: {
  key: LibraryHarnessKey;
  label: string;
  description: string;
}[] = [
  {
    key: 'claude',
    label: 'Claude Code',
    description:
      'Disables Claude auto-memory in DROIDEX chats (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1).',
  },
  {
    key: 'codex',
    label: 'Codex',
    description: 'Turns off Codex built-in thread memory in DROIDEX chats.',
  },
  {
    key: 'droid',
    label: 'Droid',
    description: 'Routes new notes and facts through DROIDEX Library tools.',
  },
  {
    key: 'opencode',
    label: 'OpenCode',
    description: 'Keeps OpenCode sessions aligned with DROIDEX Library.',
  },
];

export const IMPORT_CATEGORY_LABELS: Record<MemoryImportCategory, string> = {
  'claude-memory': 'Claude memory',
  'codex-memory': 'Codex memory',
  'harness-instructions': 'Harness instructions',
  'droidex-notes': 'DROIDEX notes',
  'droidex-memory': 'DROIDEX memory',
};

export function formatRelativeTime(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.round((nowMs - timestampMs) / 1000));
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${String(diffMin)}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${String(diffHr)}h ago`;
  const diffDays = Math.round(diffHr / 24);
  if (diffDays < 7) return `${String(diffDays)}d ago`;
  return new Date(timestampMs).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(diffDays > 300 ? { year: 'numeric' } : {}),
  });
}

export function formatFileSize(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${String(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : String(Math.round(kb))} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

interface ParsedTable {
  headers: string[];
  rows: string[][];
  truncated: boolean;
}

/** Shared RFC-4180 CSV / TSV row parser used by both table previews and Sheet Studio. */
export function parseDelimitedRows(
  raw: string,
  options?: {
    maxRows?: number;
    maxCols?: number;
    delimiter?: ',' | '\t';
    trimCells?: boolean;
    skipEmptyRows?: boolean;
  },
): { rows: string[][]; truncated: boolean } {
  const input = options?.skipEmptyRows ? raw.trim() : raw;
  if (!input.trim()) return { rows: [], truncated: false };
  const firstLine = input.split(/\r?\n/, 1)[0] ?? '';
  const delimiter =
    options?.delimiter ?? (firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',');
  const maxRows = options?.maxRows ?? Infinity;
  const maxCols = options?.maxCols ?? Infinity;
  const trimCells = options?.trimCells ?? false;
  const skipEmptyRows = options?.skipEmptyRows ?? false;

  const parsedRows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let truncated = false;

  const pushCell = () => {
    if (row.length < maxCols) row.push(trimCells ? cell.trim() : cell);
    cell = '';
  };
  const pushRow = () => {
    pushCell();
    if (!skipEmptyRows || row.some((value) => value.length > 0)) parsedRows.push(row);
    row = [];
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushCell();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      pushRow();
      if (parsedRows.length >= maxRows) {
        truncated = i < input.length - 1;
        break;
      }
    } else {
      cell += ch;
    }
  }
  if (!truncated && (cell.length > 0 || row.length > 0)) pushRow();
  return { rows: parsedRows, truncated };
}

/** Lightweight RFC-4180-compatible CSV / TSV parser for preview cards and viewer tables. */
export function parseDelimitedTable(
  raw: string,
  options?: { maxRows?: number; maxCols?: number; delimiter?: ',' | '\t' },
): ParsedTable {
  const maxRows = options?.maxRows ?? 200;
  const { rows: parsedRows, truncated } = parseDelimitedRows(raw, {
    delimiter: options?.delimiter,
    maxRows: maxRows + 1,
    maxCols: options?.maxCols ?? 40,
    trimCells: true,
    skipEmptyRows: true,
  });
  const [headers = [], ...rows] = parsedRows;
  return { headers, rows, truncated };
}

export function triggerDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}

/** Strips basic markdown syntax to produce a clean readable excerpt line for cards. */
// Prose lines only: a fence's body (a diagram, a script) says nothing at
// thumbnail size, so it is skipped along with its markers.
export function cleanMarkdownExcerpt(raw: string, maxLines = 6): string[] {
  const lines: string[] = [];
  let inFence = false;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line || /^[-*_]{3,}$/.test(line)) continue;
    lines.push(
      line
        .replace(/^#{1,6}\s+/, '')
        .replace(/^>\s+/, '')
        .replace(/^[-*+]\s+\[[ xX]\]\s+/, '• ')
        .replace(/^[-*+]\s+/, '• ')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_`~]/g, ''),
    );
    if (lines.length === maxLines) break;
  }
  return lines;
}

/** A file the user attached to a chat. The Library keeps these under Files. */
export function isUpload(artifact: ArtifactRecord): boolean {
  return artifact.authorKind === 'user' && artifact.tags.includes('attachment');
}

/** The type an artifact is listed under: uploads are files, whatever they hold. */
export function listedKind(artifact: ArtifactRecord): ArtifactKind {
  return isUpload(artifact) ? 'file' : artifact.kind;
}

export function detectSystemTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function supportedLibraryTimeZones(): string[] {
  try {
    const values = Intl.supportedValuesOf('timeZone');
    if (values.length > 0) return values;
  } catch {
    /* fallback below */
  }
  return [
    'UTC',
    'America/Los_Angeles',
    'America/Denver',
    'America/Chicago',
    'America/New_York',
    'Europe/London',
    'Europe/Paris',
    'Europe/Berlin',
    'Asia/Dubai',
    'Asia/Kolkata',
    'Asia/Singapore',
    'Asia/Tokyo',
    'Australia/Sydney',
  ];
}
