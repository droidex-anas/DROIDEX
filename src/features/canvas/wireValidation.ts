// The renderer's boundary for inbound Canvas events. The sidecar owns the
// authoritative schema; this checks the shape the projection relies on before
// any feature code can observe it.

import { isAnnotation, isAnnotationChange, MAX_ANNOTATIONS } from './annotationValidation';
import {
  isBuild,
  isDiagnostic,
  isOutlineNodeId,
  MAX_BUILD_DIAGNOSTICS,
  MAX_SOURCE_FILE_BYTES,
} from './buildValidation';
import {
  isKitDocument,
  isKitSummary,
  isKitVersion,
  isKitVersionEntry,
  isKitVersionContent,
  isTokenName,
  isTokenValue,
} from './designSystemDocumentValidation';
import type { CanvasEvent } from '@droidex/protocol';
import {
  boundedList,
  boundedText,
  count,
  id,
  isAppSessionId,
  isRect,
  list,
  record,
  text,
} from './wireChecks';

const ERROR_CODES = new Set([
  'invalid_input',
  'revision_conflict',
  'preset_read_only',
  'version_mismatch',
  'invalid_source_path',
  'unsupported_import',
  'build_timeout',
  'capture_unavailable',
  'scope_expired',
  'unknown_chat',
  'storage_failed',
  'stale_revision',
  'stale_reference',
  'ambiguous_element',
  'invalid_edit',
  'invalid_source',
  'unsupported_edit',
  'layout_conflict',
  'not_found',
]);

const REPLY_KINDS = new Set([
  'ok',
  'summaries',
  'assets',
  'attachment',
  'canvasCreated',
  'created',
  'written',
  'edited',
  'arranged',
  'removed',
  'undone',
  'renamed',
  'hiddenSet',
  'reordered',
  'annotated',
  'artifact',
  'source',
  'revisions',
  'revisionDiff',
  'designSystems',
  'designSystem',
  'designSystemVersionContent',
  'editTokens',
  'designSystemVersions',
  'designSystemSaved',
  'kitPreview',
  'kitCapture',
  'kitFonts',
  'libraryItem',
  'libraryItems',
  'libraryThumbnail',
  'cover',
  'removalPreview',
  'nativeStream',
  'nativePresented',
]);

const ADHERENCE_RULES = new Set<unknown>(['off', 'guide', 'strict']);

/** An artifact document, bounded well above a realistic design (spec §5). */
const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
// What one revision's tree may hold, matching `CANVAS_LIMITS` in the sidecar's
// schema: 64 files, each path at most 256 characters.
const MAX_SOURCE_PATHS = 64;
const MAX_SOURCE_PATH_LENGTH = 256;
// One read of a design's history asks for the whole page.
export const MAX_REVISION_PAGE_SIZE = 50;
const MAX_REVISION_DIFF_BYTES = 256 * 1024;
// `LIBRARY_LIST_LIMIT` in the sidecar's canvasLibrary.ts.
const MAX_LIBRARY_ITEMS = 50;
// A tile's picture: `MAX_THUMBNAIL_BASE64_LENGTH` in the sidecar's canvasLibrary.ts
// and `MAX_COVER_BASE64_LENGTH` in its canvasCovers.ts.
export const MAX_TILE_BASE64_LENGTH = Math.ceil((512 * 1024) / 3) * 4;
// A kit preview's capture in device pixels: `MAX_KIT_CAPTURE_BASE64_LENGTH` in the sidecar's kitCaptures.ts.
export const MAX_KIT_CAPTURE_BASE64_LENGTH = Math.ceil((2 * 1024 * 1024) / 3) * 4;
// `MAX_KIT_FONT_FACES` and `MAX_FONT_DESCRIPTOR_LENGTH` in the sidecar's kitFonts.ts.
const MAX_KIT_FONT_FACES = 16;
const MAX_FONT_DESCRIPTOR_LENGTH = 1024;
// The sidecar's `CANVAS_LIMITS.maxFramesPerCreate`.
const MAX_FRAMES_PER_CREATE = 4;
// The sidecar's `CANVAS_LIMITS.maxFrameDimensionPx`.
const MAX_FRAME_DIMENSION_PX = 8192;
// The sidecar's `CANVAS_LIMITS.maxFrameNameLength`, which bounds a library item's name too.
export const MAX_FRAME_NAME_LENGTH = 120;
const utf8 = new TextEncoder();

export function isCanvasEvent(value: Record<string, unknown>): value is CanvasEvent {
  switch (value.type) {
    case 'canvas.summaries':
      return list(value.summaries, isSummary);
    case 'canvas.snapshot':
      return id(value.requestId) && isSnapshot(value.snapshot);
    case 'canvas.change':
      return isChange(value.change);
    case 'canvas.captureRequest':
      return (
        id(value.captureId) &&
        id(value.canvasId) &&
        id(value.designId) &&
        id(value.revisionId) &&
        isCaptureImage(value.image)
      );
    case 'canvas.designSystemsChanged':
      return id(value.id);
    case 'canvas.result':
      if (!id(value.requestId)) return false;
      return value.ok === true ? isReply(value.reply) : value.ok === false && isError(value.error);
    default:
      return false;
  }
}

function isReply(value: unknown): boolean {
  if (!record(value) || typeof value.kind !== 'string' || !REPLY_KINDS.has(value.kind))
    return false;
  switch (value.kind) {
    case 'summaries':
      return list(value.summaries, isSummary);
    case 'assets':
      return list(
        value.assets,
        (asset) =>
          record(asset) &&
          typeof asset.assetId === 'string' &&
          /^[0-9a-f]{64}$/.test(asset.assetId) &&
          (asset.mediaType === 'image/png' ||
            asset.mediaType === 'image/jpeg' ||
            asset.mediaType === 'image/webp' ||
            asset.mediaType === 'image/svg+xml') &&
          count(asset.byteLength) &&
          asset.byteLength > 0 &&
          asset.byteLength <= 10 * 1024 * 1024 &&
          count(asset.width) &&
          asset.width > 0 &&
          asset.width <= 8192 &&
          count(asset.height) &&
          asset.height > 0 &&
          asset.height <= 8192,
      );
    case 'attachment':
      return (
        (value.canvasId === null || id(value.canvasId)) &&
        (value.outdated === undefined ||
          (record(value.outdated) && id(value.outdated.canvasId) && text(value.outdated.name)))
      );
    case 'canvasCreated':
      return id(value.canvasId) && (value.attachedCanvasId === null || id(value.attachedCanvasId));
    case 'created':
      return (
        record(value.created) &&
        id(value.created.canvasId) &&
        list(value.created.frames, isFrame) &&
        (value.created.svgAsImage === undefined ||
          boundedList(value.created.svgAsImage, MAX_FRAMES_PER_CREATE, isSvgAsImage))
      );
    case 'written':
      return isReceipt(value.receipt);
    case 'edited':
      return isReceipt(value.receipt) && (value.landed === null || isOutlineNodeId(value.landed));
    case 'arranged':
    case 'undone':
    case 'renamed':
    case 'hiddenSet':
    case 'reordered':
    case 'annotated':
      return isChange(value.change);
    case 'removed':
      return id(value.undoId);
    case 'artifact':
      return value.artifact === null || isArtifact(value.artifact);
    case 'nativeStream':
      return typeof value.port === 'number' && value.port > 0 && value.port < 65536;
    case 'nativePresented':
      return typeof value.streaming === 'boolean';
    case 'source':
      return isSourceTree(value.files);
    case 'revisions':
      return boundedList(value.revisions, MAX_REVISION_PAGE_SIZE, isRevisionSummary);
    case 'revisionDiff':
      return isRevisionDiff(value.diff);
    case 'designSystems':
      return list(value.systems, isKitSummary);
    case 'designSystem':
      return isKitDocument(value.system);
    case 'designSystemVersionContent':
      return isKitVersionContent(value.content);
    case 'editTokens':
      return isEditTokens(value.tokens);
    case 'designSystemVersions':
      return list(value.versions, isKitVersionEntry);
    case 'designSystemSaved':
      return (
        isKitVersion(value.ref) &&
        boundedList(value.diagnostics, MAX_BUILD_DIAGNOSTICS, isDiagnostic)
      );
    case 'libraryItem':
      return isLibraryItem(value.item);
    case 'libraryItems':
      return boundedList(value.items, MAX_LIBRARY_ITEMS, isLibraryItem);
    case 'kitPreview':
      return isKitPreview(value.preview);
    case 'libraryThumbnail':
    case 'cover':
      return isPngOrNone(value.png, MAX_TILE_BASE64_LENGTH);
    case 'kitCapture':
      return isPngOrNone(value.png, MAX_KIT_CAPTURE_BASE64_LENGTH);
    case 'kitFonts':
      return boundedList(value.faces, MAX_KIT_FONT_FACES, isKitFontFace);
    case 'removalPreview':
      return (
        record(value.preview) &&
        id(value.preview.canvasId) &&
        text(value.preview.name) &&
        count(value.preview.sequence) &&
        list(value.preview.attachedAppSessionIds, isAppSessionId) &&
        list(value.preview.activeTurnAppSessionIds, isAppSessionId) &&
        list(value.preview.buildingDesignIds, id)
      );
    default:
      return true;
  }
}

function isCaptureImage(value: unknown): boolean {
  if (!record(value)) return false;
  if (value.format === 'svg') return true;
  return value.format === 'png' && [1, 2, 3, null].includes(value.scale as number | null);
}

/** A base64 PNG within `maxLength`, or null where there is none. */
function isPngOrNone(value: unknown, maxLength: number): boolean {
  return value === null || (typeof value === 'string' && value.length <= maxLength);
}

// A face's WOFF2 data is part of one kit stylesheet.
function isKitFontFace(value: unknown): boolean {
  return (
    record(value) &&
    boundedText(value.family, MAX_FONT_DESCRIPTOR_LENGTH) &&
    boundedText(value.style, MAX_FONT_DESCRIPTOR_LENGTH) &&
    boundedText(value.weight, MAX_FONT_DESCRIPTOR_LENGTH) &&
    boundedText(value.unicodeRange, MAX_FONT_DESCRIPTOR_LENGTH) &&
    boundedText(value.woff2, MAX_SOURCE_FILE_BYTES)
  );
}

function isLibraryItem(value: unknown): boolean {
  return (
    record(value) &&
    id(value.itemId) &&
    boundedText(value.name, MAX_FRAME_NAME_LENGTH) &&
    id(value.sourceCanvasId) &&
    record(value.source) &&
    id(value.source.designId) &&
    id(value.source.revisionId) &&
    isFrameDimension(value.width) &&
    isFrameDimension(value.height) &&
    isDesignSystem(value.designSystem)
  );
}

function isFrameDimension(value: unknown): boolean {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_FRAME_DIMENSION_PX
  );
}

function isSourceTree(value: unknown): boolean {
  if (!record(value)) return false;
  const paths = Object.keys(value);
  return (
    paths.length <= MAX_SOURCE_PATHS &&
    paths.every((path) => {
      const content = value[path];
      return (
        boundedText(path, MAX_SOURCE_PATH_LENGTH) &&
        typeof content === 'string' &&
        content.length <= MAX_SOURCE_FILE_BYTES
      );
    })
  );
}

function isRevisionSummary(value: unknown): boolean {
  if (!isRevisionCommit(value)) return false;
  if (value.state === 'damaged') return true;
  return (
    value.state === 'saved' &&
    count(value.createdAt) &&
    isDesignSystem(value.designSystem) &&
    typeof value.buildStatus === 'string' &&
    ['ready', 'failed', 'building', 'unbuilt'].includes(value.buildStatus)
  );
}

function isRevisionCommit(value: unknown): value is Record<string, unknown> {
  if (!record(value) || !record(value.author)) return false;
  return (
    id(value.revisionId) &&
    count(value.version) &&
    value.version >= 1 &&
    count(value.sequence) &&
    (value.author.kind === 'user' ||
      (value.author.kind === 'agent' && id(value.author.scopeRef))) &&
    typeof value.mutationKind === 'string' &&
    ['create', 'write', 'edit', 'restore'].includes(value.mutationKind)
  );
}

// Two revisions can name up to twice one tree's paths; the diff text shares one byte cap.
function isRevisionDiff(value: unknown): boolean {
  if (!record(value) || !id(value.from) || !id(value.to)) return false;
  let bytes = 0;
  return boundedList(value.files, MAX_SOURCE_PATHS * 2, (file) => {
    if (
      !record(file) ||
      !boundedText(file.path, MAX_SOURCE_PATH_LENGTH) ||
      typeof file.diff !== 'string' ||
      typeof file.truncated !== 'boolean' ||
      typeof file.kind !== 'string' ||
      !['added', 'removed', 'modified'].includes(file.kind)
    )
      return false;
    if (file.diff.length > MAX_REVISION_DIFF_BYTES) return false;
    bytes += utf8.encode(file.diff).byteLength;
    return bytes <= MAX_REVISION_DIFF_BYTES;
  });
}

function isArtifact(value: unknown): boolean {
  return (
    record(value) &&
    id(value.artifactId) &&
    typeof value.html === 'string' &&
    value.html.length > 0 &&
    value.html.length <= MAX_ARTIFACT_BYTES
  );
}

function isKitPreview(value: unknown): boolean {
  if (!record(value)) return false;
  if (value.status === 'ready') return isArtifact(value.artifact);
  return (
    value.status === 'failed' && boundedList(value.diagnostics, MAX_BUILD_DIAGNOSTICS, isDiagnostic)
  );
}

function isSnapshot(value: unknown): boolean {
  return (
    record(value) &&
    id(value.canvasId) &&
    count(value.sequence) &&
    list(value.frames, isFrame) &&
    count(value.annotationsVersion) &&
    boundedList(value.annotations, MAX_ANNOTATIONS, isAnnotation)
  );
}

function isChange(value: unknown): boolean {
  return (
    record(value) &&
    id(value.canvasId) &&
    count(value.sequence) &&
    list(value.frames, isChangedFrame) &&
    list(value.builds, isFrameBuild) &&
    list(value.removedDesignIds, id) &&
    (value.annotations === undefined || isAnnotationChange(value.annotations)) &&
    (value.order === undefined || isStackingOrder(value.order))
  );
}

/** The whole stacking order, which names each frame once and at least one. */
function isStackingOrder(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(id) &&
    new Set(value).size === value.length
  );
}

function isSummary(value: unknown): boolean {
  return (
    record(value) &&
    id(value.canvasId) &&
    text(value.name) &&
    count(value.updatedAt) &&
    count(value.designCount) &&
    list(value.attachedAppSessionIds, isAppSessionId) &&
    ADHERENCE_RULES.has(value.designSystemAdherence)
  );
}

function isReceipt(value: unknown): boolean {
  return record(value) && id(value.designId) && id(value.revisionId) && count(value.sequence);
}

function isSvgAsImage(value: unknown): boolean {
  return (
    record(value) &&
    id(value.designId) &&
    (value.reason === 'too_large' || value.reason === 'stylesheet')
  );
}

// Property keys bound at the whitelisted properties; the token caps are the
// document's (MAX_TOKENS in designSystemDocumentValidation.ts).
const MAX_EDIT_TOKEN_PROPERTIES = 64;
const MAX_EDIT_TOKENS_PER_PROPERTY = 256;

function isEditTokens(value: unknown): boolean {
  if (!record(value) || Object.keys(value).length > MAX_EDIT_TOKEN_PROPERTIES) return false;
  return Object.values(value).every((options) =>
    boundedList(options, MAX_EDIT_TOKENS_PER_PROPERTY, isEditToken),
  );
}

function isEditToken(token: unknown): boolean {
  if (!record(token) || !isTokenName(token.name)) return false;
  if (token.value !== undefined)
    return isTokenValue(token.value) && token.light === undefined && token.dark === undefined;
  return isTokenValue(token.light) && isTokenValue(token.dark);
}

function isFrame(value: unknown): boolean {
  return isChangedFrame(value) && isBuild(value.build);
}

function isFrameBuild(value: unknown): boolean {
  return record(value) && id(value.designId) && isBuild(value.build);
}

function isChangedFrame(value: unknown): value is Record<string, unknown> {
  return (
    record(value) &&
    id(value.designId) &&
    text(value.name) &&
    isRect(value.rect) &&
    count(value.layoutVersion) &&
    count(value.manifestVersion) &&
    (value.revisionId === null || id(value.revisionId)) &&
    isDesignSystem(value.designSystem) &&
    (value.variantOf === null || id(value.variantOf)) &&
    (value.seededRevisionId === null || id(value.seededRevisionId)) &&
    typeof value.hidden === 'boolean'
  );
}

function isDesignSystem(value: unknown): boolean {
  return (
    record(value) &&
    id(value.id) &&
    count(value.version) &&
    (value.mode === 'light' || value.mode === 'dark')
  );
}

function isError(value: unknown): boolean {
  return (
    record(value) &&
    typeof value.code === 'string' &&
    ERROR_CODES.has(value.code) &&
    text(value.message) &&
    (value.code === 'layout_conflict'
      ? isRect(value.currentRect)
      : value.currentRect === undefined) &&
    (value.latestVersion === undefined ||
      (value.code === 'revision_conflict' && count(value.latestVersion)))
  );
}
