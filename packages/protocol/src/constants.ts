export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

let utf8Encoder: TextEncoder | undefined;

export function utf8ByteLength(value: string): number {
  utf8Encoder ??= new TextEncoder();
  return utf8Encoder.encode(value).byteLength;
}

export function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export function hasDuplicate(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

export const CANVAS_LIMITS = {
  maxFramesPerCreate: 4,
  maxFramesPerArrange: 256,
  maxFramesPerRemoval: 256,
  maxSourceFilesPerDesign: 64,
  maxDesignSourceBytes: 1_048_576,
  maxFileBytes: 262_144,
  maxSourceElements: 8192,
  maxOutlineLabelCodePoints: 64,
  maxFrameDimensionPx: 8192,
  maxIdentifierLength: 128,
  maxFrameNameLength: 120,
  maxSourcePathLength: 256,
  maxPinnedDesigns: 32,
  maxPinnedElements: 32,
  maxPinnedImages: 8,
  maxInstancePathLength: 512,
  maxRevisionPageSize: 50,
  maxRevisionDiffBytes: 262_144,
  maxStylesPerEdit: 64,
  buildSlots: 2,
  buildDeadlineMs: 15_000,
} as const;

export const ANNOTATION_LIMITS = {
  maxAnnotationsPerCanvas: 256,
  maxUpsertsPerChange: 64,
  maxDeletesPerChange: 256,
  maxDrawnPathPoints: 2048,
  maxSavedPathPoints: 128,
  maxTextLength: 2000,
  maxDimensionPx: 65_536,
  maxCoordinatePx: 10_000_000,
} as const;

export const DOCUMENT_LIMITS = {
  maxSections: 16,
  maxItemsPerSection: 64,
  maxTitleLength: 120,
  maxTokens: 256,
  maxTokenValueLength: 160,
  maxTokenNoteBytes: 400,
  maxNoteBytes: 8_192,
  maxItemNoteBytes: 1_024,
  maxPreviews: 24,
  maxAssets: 48,
  previewWidthPx: { min: 240, max: 1440 },
  previewHeightPx: { min: 120, max: 1200 },
  maxDocumentBytes: 262_144,
} as const;

export const CATALOG_LIMITS = {
  maxEntries: 128,
  maxJsxBytes: 4_096,
  maxNameLength: 80,
  maxNoteLength: 200,
  maxNamesPerEntry: 64,
  maxPropsPerEntry: 8,
  maxOptionsPerProp: 32,
} as const;

export const TOKEN_KINDS = [
  'colors',
  'typography',
  'spacing',
  'radius',
  'shadows',
  'size',
  'z-index',
  'motion',
  'tokens',
] as const;

export const CANONICAL_SECTION_ORDER = [
  'notes',
  'colors',
  'typography',
  'spacing',
  'radius',
  'shadows',
  'size',
  'z-index',
  'motion',
  'tokens',
  'components',
  'assets',
] as const;

export const LIBRARY_SKIP_REASONS = [
  'over_limit',
  'unreadable',
  'unsupported_import',
  'needs_left_out',
  'duplicate_export',
  'no_exports',
  'not_a_component',
  'demo_left_out',
] as const;

export const DETAILED_SKIP_REASONS: ReadonlySet<string> = /* @__PURE__ */ new Set([
  'unsupported_import',
  'needs_left_out',
  'duplicate_export',
  'demo_left_out',
]);

export const KEPT_SKIP_REASONS: ReadonlySet<string> = /* @__PURE__ */ new Set([
  'no_exports',
  'duplicate_export',
  'demo_left_out',
]);

export const HOST_PATH = /^(?:[\\/]|[a-z]:[\\/]|file:)/i;

export const MAX_KIT_NAME_LENGTH = 120;
export const MAX_ASSETS = 48;
export const MAX_REVISION_PAGE_SIZE = 50;
export const MAX_FRAME_NAME_LENGTH = 120;
export const MAX_SOURCE_FILE_BYTES = 262_144;
export const MAX_BUILD_DIAGNOSTICS = 64;
export const MAX_TILE_BASE64_LENGTH = 699_052;
export const MAX_KIT_CAPTURE_BASE64_LENGTH = 2_796_204;
export const MAX_PROJECT_PATH_LENGTH = 1024;
export const MAX_PROJECT_FILES = 8;
export const MAX_LIBRARY_EXPORTS = 1024;
export const MAX_LIBRARY_SKIPS = 128;
export const MAX_PATH_DATA_LENGTH = 32_768;

const TOKEN_NAME_RE = /^--[a-z0-9]+(-[a-z0-9]+)*$/;
const UNSAFE_TOKEN_VALUE_RE = /[;{}<>\n\r\t]|\/\*/;

export function isTokenName(value: unknown): boolean {
  return typeof value === 'string' && TOKEN_NAME_RE.test(value);
}

export function isTokenValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= DOCUMENT_LIMITS.maxTokenValueLength &&
    !UNSAFE_TOKEN_VALUE_RE.test(trimmed)
  );
}

const PATH_COMMAND_NUMBERS = /* @__PURE__ */ new Map<string, number>([
  ['M', 2],
  ['L', 2],
  ['H', 1],
  ['V', 1],
  ['C', 6],
  ['S', 4],
  ['Q', 4],
  ['T', 2],
  ['A', 7],
  ['Z', 0],
]);
const PATH_SPACES = / */y;
const PATH_SEPARATOR = / *,? */y;
const PATH_NUMBER = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?/y;
const PATH_FLAG = /[01]/y;
const MAX_PATH_NUMBER = 1e38;
const MAX_PATH_EXPONENT = 38;

interface PathReader {
  d: string;
  at: number;
}

function readPattern(reader: PathReader, pattern: RegExp): RegExpExecArray | null {
  pattern.lastIndex = reader.at;
  const found = pattern.exec(reader.d);
  if (found) reader.at = pattern.lastIndex;
  return found;
}

function asciiUpper(character: string): string {
  return /^[a-z]$/.test(character) ? character.toUpperCase() : character;
}

function isPathNumberInRange(numberText: string, exponent: string | undefined): boolean {
  return (
    Math.abs(Number(numberText)) <= MAX_PATH_NUMBER && Number(exponent ?? 0) <= MAX_PATH_EXPONENT
  );
}

function readPathSegment(reader: PathReader, command: string, count: number): boolean | null {
  let comma = false;
  for (let index = 0; index < count; index += 1) {
    const isFlag = command === 'A' && (index === 3 || index === 4);
    const found = readPattern(reader, isFlag ? PATH_FLAG : PATH_NUMBER);
    if (!found || (!isFlag && !isPathNumberInRange(found[0], found[1]))) return null;
    comma = readPattern(reader, PATH_SEPARATOR)?.[0].includes(',') ?? false;
  }
  return comma;
}

function readPathSegments(reader: PathReader, command: string): boolean {
  const count = PATH_COMMAND_NUMBERS.get(command);
  if (count === undefined) return false;
  if (count === 0) return true;
  let comma = false;
  do {
    const next = readPathSegment(reader, command, count);
    if (next === null) return false;
    comma = next;
  } while (
    comma ||
    (reader.at < reader.d.length &&
      !PATH_COMMAND_NUMBERS.has(asciiUpper(reader.d.charAt(reader.at))))
  );
  return true;
}

export function isPathData(d: string): boolean {
  if (d.length > MAX_PATH_DATA_LENGTH) return false;
  const reader: PathReader = { d, at: 0 };
  readPattern(reader, PATH_SPACES);
  if (asciiUpper(d.charAt(reader.at)) !== 'M') return false;
  while (reader.at < d.length) {
    const command = asciiUpper(d.charAt(reader.at));
    reader.at += 1;
    readPattern(reader, PATH_SPACES);
    if (!readPathSegments(reader, command)) return false;
  }
  return true;
}
