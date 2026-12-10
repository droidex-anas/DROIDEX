// The renderer's check of a design system document a Canvas reply carries. Its
// rules mirror `documentSectionsSchema` in the sidecar's designSystemDocument.ts
// and the kit replies of its designSystemCommands.ts; wireValidation.ts owns
// the rest of the reply.

import {
  arr,
  boundedInt,
  boundedStr,
  isBool,
  isNonNegInt,
  isRecord,
  isStr,
  lit,
  nullable,
  obj,
  oneOf,
  opt,
  or,
  strictObj,
  type Check,
  type DocumentSection,
} from '@droidex/protocol';
import { id, isAppSessionId } from './wireChecks';

const MAX_SECTIONS = 16;
const MAX_ITEMS_PER_SECTION = 64;
const MAX_TITLE_LENGTH = 120;
const MAX_TOKENS = 256;
const MAX_TOKEN_VALUE_LENGTH = 160;
const MAX_TOKEN_NOTE_BYTES = 400;
const MAX_NOTE_BYTES = 8 * 1024;
const MAX_ITEM_NOTE_BYTES = 1024;
const MAX_PREVIEWS = 24;
export const MAX_ASSETS = 48;
export const MAX_KIT_NAME_LENGTH = 120;
const MAX_SOURCE_PATH_LENGTH = 256;
const MAX_EXAMPLES = 64;
const MAX_CATALOG_ENTRIES = 128;
const MAX_CATALOG_NAME_LENGTH = 80;
const MAX_CATALOG_NOTE_LENGTH = 200;
const MAX_CATALOG_PROPS = 8;
const MAX_PROP_OPTIONS = 32;
const PROP_NAME = /^[A-Za-z_$][\w$]{0,79}$/;
const PROP_OPTION = /^[A-Za-z0-9][\w-]{0,39}$/;
const MAX_PROJECT_NAME_LENGTH = 255;
const MAX_PROJECT_FILES = 8;
const MAX_PROJECT_PATH_LENGTH = 1024;
const MAX_LIBRARY_EXPORTS = 1024;
const MAX_LIBRARY_SKIPS = 128;

const isSkipReason = oneOf([
  'over_limit',
  'unreadable',
  'unsupported_import',
  'needs_left_out',
  'duplicate_export',
  'no_exports',
  'not_a_component',
  'demo_left_out',
] as const);
const DETAILED_SKIP_REASONS = new Set<unknown>([
  'unsupported_import',
  'needs_left_out',
  'duplicate_export',
  'demo_left_out',
]);
const KEPT_SKIP_REASONS = new Set<unknown>(['no_exports', 'duplicate_export', 'demo_left_out']);
const HOST_PATH = /^(?:[\\/]|[a-z]:[\\/]|file:)/i;
const EXPORT_NAME = /^[A-Za-z$][\w$]{0,127}$/;
const TOKEN_KINDS = new Set<unknown>([
  'colors',
  'typography',
  'spacing',
  'radius',
  'shadows',
  'size',
  'z-index',
  'motion',
  'tokens',
]);
const RESERVED_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const ITEM_ID = /^[a-z0-9-]{1,48}$/;
const NOTE_LABEL = /^[a-z0-9][a-z0-9-]*\.md$/;
const TOKEN_NAME = /^--[a-z0-9]+(-[a-z0-9]+)*$/;
const ASSET_ID = /^[0-9a-f]{64}$/;
const UNSAFE_TOKEN_VALUE = /[;{}<>\n\r\t]|\/\*/;
const UNPAIRED_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const utf8 = new TextEncoder();

const regexStr =
  (re: RegExp): Check =>
  (v) =>
    isStr(v) && re.test(v);

const isItemId = regexStr(ITEM_ID);
const isAssetId = regexStr(ASSET_ID);
const isPropOption = regexStr(PROP_OPTION);
const isTitle: Check = (v) => isStr(v) && boundedStr(MAX_TITLE_LENGTH)(v.trim());
const isKitName = boundedStr(MAX_KIT_NAME_LENGTH);
const isProjectPath = boundedStr(MAX_PROJECT_PATH_LENGTH);
const isReviewText: Check = (v) => isProjectPath(v) && !HOST_PATH.test(v);
const isKitKind = oneOf(['auto', 'preset', 'user'] as const);
const isTimestamp: Check = (v) => isStr(v) && !Number.isNaN(Date.parse(v));

const isTextOfAtMost =
  (maxBytes: number): Check =>
  (v) =>
    isStr(v) && utf8.encode(v).byteLength <= maxBytes;

const isOptionalNote = (maxBytes: number): Check => opt(isTextOfAtMost(maxBytes));

export function isTokenName(value: unknown): boolean {
  return isStr(value) && TOKEN_NAME.test(value);
}

/** A value the sidecar trims and then pastes into a stylesheet rule. */
export function isTokenValue(value: unknown): boolean {
  if (!isStr(value)) return false;
  const trimmed = value.trim();
  return boundedStr(MAX_TOKEN_VALUE_LENGTH)(trimmed) && !UNSAFE_TOKEN_VALUE.test(trimmed);
}

const isNote = strictObj({
  kind: lit('note'),
  id: isItemId,
  label: (v) => boundedStr(48)(v) && NOTE_LABEL.test(v),
  body: isTextOfAtMost(MAX_NOTE_BYTES),
  author: oneOf(['user', 'agent'] as const),
});

const isToken = or(
  strictObj({
    name: isTokenName,
    note: isOptionalNote(MAX_TOKEN_NOTE_BYTES),
    value: isTokenValue,
  }),
  strictObj({
    name: isTokenName,
    note: isOptionalNote(MAX_TOKEN_NOTE_BYTES),
    light: isTokenValue,
    dark: isTokenValue,
  }),
);

const isTokenGroup = strictObj({
  kind: lit('group'),
  id: isItemId,
  title: isTitle,
  tokens: arr(isToken, MAX_TOKENS),
});

const isPreview = strictObj({
  kind: lit('preview'),
  id: isItemId,
  title: isTitle,
  example: isSourcePath,
  width: boundedInt(240, 1440),
  height: boundedInt(120, 1200),
  note: isOptionalNote(MAX_ITEM_NOTE_BYTES),
});

const isAsset = strictObj({
  kind: lit('asset'),
  id: isItemId,
  name: isTitle,
  assetId: isAssetId,
  note: isOptionalNote(MAX_ITEM_NOTE_BYTES),
});

function itemCheck(kind: unknown): Check | null {
  if (kind === 'notes' || kind === 'components') return or(isNote, isPreview);
  if (kind === 'assets') return or(isNote, isAsset);
  if (TOKEN_KINDS.has(kind)) return or(isNote, isTokenGroup);
  return null;
}

const isSectionShape = strictObj(
  {
    kind: (k) => itemCheck(k) !== null,
    id: isItemId,
    title: isTitle,
    items: (x) => Array.isArray(x),
  },
  (v) => {
    const check = itemCheck(v['kind']);
    return check !== null && arr(check, MAX_ITEMS_PER_SECTION)(v['items']);
  },
);

function isSection(value: unknown): value is DocumentSection {
  return isSectionShape(value);
}

interface DocumentSets {
  ids: Set<string>;
  labels: Set<string>;
  tokenNames: Set<string>;
  previewTitles: Set<string>;
  assetNames: Set<string>;
}

function claim(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

function claimSectionItem(item: DocumentSection['items'][number], sets: DocumentSets): boolean {
  if (!claim(sets.ids, item.id)) return false;
  switch (item.kind) {
    case 'note':
      return claim(sets.labels, item.label);
    case 'group':
      return item.tokens.every((token) => claim(sets.tokenNames, token.name));
    case 'preview':
      return item.id !== 'cover' && claim(sets.previewTitles, item.title.trim());
    case 'asset':
      return claim(sets.assetNames, item.name.trim());
  }
}

function isConsistent(sections: DocumentSection[]): boolean {
  const kinds = new Set<string>();
  const sets: DocumentSets = {
    ids: new Set(),
    labels: new Set(),
    tokenNames: new Set(),
    previewTitles: new Set(),
    assetNames: new Set(),
  };
  for (const section of sections) {
    if (section.kind !== 'notes' && !claim(kinds, section.kind)) return false;
    if (!claim(sets.ids, section.id)) return false;
    if (!section.items.every((item) => claimSectionItem(item, sets))) return false;
  }
  return (
    sets.tokenNames.size <= MAX_TOKENS &&
    sets.previewTitles.size <= MAX_PREVIEWS &&
    sets.assetNames.size <= MAX_ASSETS
  );
}

export function isDocumentSections(value: unknown): value is DocumentSection[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_SECTIONS &&
    value.every(isSection) &&
    isConsistent(value)
  );
}

const isSwatch = obj({ surface: isTokenValue, accent: isTokenValue });

export const isKitSummary = obj({
  id,
  version: isNonNegInt,
  name: isKitName,
  kind: isKitKind,
  swatches: obj({ light: isSwatch, dark: isSwatch }),
  cover: isBool,
  savedAt: nullable(isTimestamp),
  proposal: isBool,
});

const isCover = nullable(
  or(
    strictObj({ kind: lit('preview'), example: isSourcePath }),
    strictObj({ kind: lit('image'), assetId: isAssetId }),
  ),
);

export const isKitVersionContent = obj({
  name: isKitName,
  cover: isCover,
  sections: isDocumentSections,
});

const isSavedBy = obj(
  {},
  (v) => v['actor'] === 'user' || (v['actor'] === 'agent' && isAppSessionId(v['appSessionId'])),
);

const isKitProposal = strictObj({
  proposalId: id,
  baseVersion: isNonNegInt,
  proposedAt: isTimestamp,
  appSessionId: isAppSessionId,
  name: isKitName,
  cover: isCover,
  sections: isDocumentSections,
});

function isUniqueBy(list: unknown, key: string): boolean {
  if (!Array.isArray(list)) return false;
  const values = list.map((each: unknown) => (isRecord(each) ? each[key] : null));
  return new Set(values).size === values.length;
}

const isNameMap =
  (max: number, isKey: (key: string) => boolean, isVal: Check): Check =>
  (v) => {
    if (!isRecord(v)) return false;
    const entries = Object.entries(v);
    return entries.length <= max && entries.every(([k, val]) => isKey(k) && isVal(val));
  };

const isLibrarySkip = strictObj(
  { file: isReviewText, reason: isSkipReason, detail: () => true },
  (v) =>
    DETAILED_SKIP_REASONS.has(v['reason']) ? isReviewText(v['detail']) : v['detail'] === null,
);

function listsAtMostItsCounts(v: Record<string, unknown>): boolean {
  const skipped = v['skipped'];
  const skippedCount = v['skippedCount'];
  const partialCount = v['partialCount'];
  if (!Array.isArray(skipped) || !isNonNegInt(skippedCount) || !isNonNegInt(partialCount))
    return false;
  const kept = skipped.filter(
    (skip) => isRecord(skip) && KEPT_SKIP_REASONS.has(skip['reason']),
  ).length;
  return kept <= partialCount && skipped.length - kept <= skippedCount;
}

const isLibraryProvenance = strictObj(
  {
    kind: lit('shadcn'),
    components: isNameMap(MAX_LIBRARY_EXPORTS, (k) => EXPORT_NAME.test(k), isProjectPath),
    tokens: isNameMap(MAX_TOKENS, isTokenName, isTokenName),
    skipped: (v) => arr(isLibrarySkip, MAX_LIBRARY_SKIPS)(v) && isUniqueBy(v, 'file'),
    skippedCount: isNonNegInt,
    partialCount: isNonNegInt,
  },
  listsAtMostItsCounts,
);

const isProjectProvenance = obj({
  name: boundedStr(MAX_PROJECT_NAME_LENGTH),
  files: (v) => Array.isArray(v) && v.length > 0 && arr(isProjectPath, MAX_PROJECT_FILES)(v),
  library: opt(isLibraryProvenance),
});

export function isKitVersion(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && id(value['id']) && isNonNegInt(value['version']);
}

function isKitProvenance(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value['copiedFrom'] !== undefined) return isKitVersion(value['copiedFrom']);
  if (value['project'] !== undefined) return isProjectProvenance(value['project']);
  return id(value['sourceCanvasId']) && obj({ designId: id, revisionId: id })(value['revision']);
}

const isCatalogProp = strictObj(
  {
    name: regexStr(PROP_NAME),
    options: (v) =>
      Array.isArray(v) &&
      v.length >= 2 &&
      arr(isPropOption, MAX_PROP_OPTIONS)(v) &&
      new Set(v).size === v.length,
    default: () => true,
  },
  (v) => Array.isArray(v['options']) && v['options'].includes(v['default']),
);

const isCatalogListing = strictObj({
  name: boundedStr(MAX_CATALOG_NAME_LENGTH),
  module: nullable(isSourcePath),
  note: nullable(boundedStr(MAX_CATALOG_NOTE_LENGTH)),
  props: (v) => arr(isCatalogProp, MAX_CATALOG_PROPS)(v) && isUniqueBy(v, 'name'),
});

export const isKitDocument = obj({
  id,
  version: isNonNegInt,
  latestVersion: isNonNegInt,
  name: isKitName,
  cover: isCover,
  sections: isDocumentSections,
  kind: isKitKind,
  examples: arr(isSourcePath, MAX_EXAMPLES),
  catalog: (v) => arr(isCatalogListing, MAX_CATALOG_ENTRIES)(v) && isUniqueBy(v, 'name'),
  unmapped: arr(isTokenName, MAX_TOKENS),
  provenance: nullable(isKitProvenance),
  savedAt: nullable(isTimestamp),
  savedBy: nullable(isSavedBy),
  proposal: nullable(isKitProposal),
});

export const isKitVersionEntry = obj({
  version: isNonNegInt,
  savedAt: isTimestamp,
  savedBy: isSavedBy,
});

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function isSourcePath(value: unknown): boolean {
  if (!boundedStr(MAX_SOURCE_PATH_LENGTH)(value)) return false;
  if (value.includes('\\') || hasControlCharacter(value) || UNPAIRED_SURROGATE.test(value))
    return false;
  return value
    .split('/')
    .every(
      (segment) =>
        segment !== '' &&
        segment !== '.' &&
        segment !== '..' &&
        !RESERVED_PATH_SEGMENTS.has(segment),
    );
}
