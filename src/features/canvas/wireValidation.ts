import {
  arr,
  boundedInt,
  boundedStr,
  fields,
  isBool,
  isNonNegInt,
  isNum,
  isPosInt,
  isRecord,
  isStr,
  nullable,
  obj,
  oneOf,
  opt,
  rec,
  tagged,
  type CanvasEvent,
  type CanvasReply,
  type CaptureImage,
  type KitPreview,
} from '@droidex/protocol';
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
  isKitVersionContent,
  isKitVersionEntry,
  isTokenName,
  isTokenValue,
} from './designSystemDocumentValidation';
import { id, isAppSessionId, isRect, text } from './wireChecks';

const isErrorCode = oneOf([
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
] as const);

const isAdherenceRule = oneOf(['off', 'guide', 'strict'] as const);
const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
const MAX_SOURCE_PATHS = 64;
const MAX_SOURCE_PATH_LENGTH = 256;
export const MAX_REVISION_PAGE_SIZE = 50;
const MAX_REVISION_DIFF_BYTES = 256 * 1024;
const MAX_LIBRARY_ITEMS = 50;
export const MAX_TILE_BASE64_LENGTH = Math.ceil((512 * 1024) / 3) * 4;
export const MAX_KIT_CAPTURE_BASE64_LENGTH = Math.ceil((2 * 1024 * 1024) / 3) * 4;
const MAX_KIT_FONT_FACES = 16;
const MAX_FONT_DESCRIPTOR_LENGTH = 1024;
const MAX_FRAMES_PER_CREATE = 4;
const MAX_FRAME_DIMENSION_PX = 8192;
export const MAX_FRAME_NAME_LENGTH = 120;
const MAX_EDIT_TOKEN_PROPERTIES = 64;
const MAX_EDIT_TOKENS_PER_PROPERTY = 256;
const utf8 = new TextEncoder();

const isFrameDimension = (v: unknown): boolean => isNum(v) && v > 0 && v <= MAX_FRAME_DIMENSION_PX;
const isPngOrNone =
  (maxLength: number) =>
  (v: unknown): boolean =>
    v === null || (isStr(v) && v.length <= maxLength);
const isFontDescriptor = boundedStr(MAX_FONT_DESCRIPTOR_LENGTH);

const isDesignSystem = obj({
  id,
  version: isNonNegInt,
  mode: oneOf(['light', 'dark'] as const),
});

const isChangedFrame = obj({
  designId: id,
  name: text,
  rect: isRect,
  layoutVersion: isNonNegInt,
  manifestVersion: isNonNegInt,
  revisionId: nullable(id),
  designSystem: isDesignSystem,
  variantOf: nullable(id),
  seededRevisionId: nullable(id),
  hidden: isBool,
});

const isFrame = (v: unknown): boolean => isChangedFrame(v) && isRecord(v) && isBuild(v['build']);
const isFrameBuild = obj({ designId: id, build: isBuild });

const isStackingOrder = (v: unknown): boolean =>
  Array.isArray(v) && v.length > 0 && v.every(id) && new Set(v).size === v.length;

const isSummary = obj({
  canvasId: id,
  name: text,
  updatedAt: isNonNegInt,
  designCount: isNonNegInt,
  attachedAppSessionIds: arr(isAppSessionId),
  designSystemAdherence: isAdherenceRule,
});

const isSnapshot = obj({
  canvasId: id,
  sequence: isNonNegInt,
  frames: arr(isFrame),
  annotationsVersion: isNonNegInt,
  annotations: arr(isAnnotation, MAX_ANNOTATIONS),
});

const isChange = obj({
  canvasId: id,
  sequence: isNonNegInt,
  frames: arr(isChangedFrame),
  builds: arr(isFrameBuild),
  removedDesignIds: arr(id),
  annotations: opt(isAnnotationChange),
  order: opt(isStackingOrder),
});

const isReceipt = obj({ designId: id, revisionId: id, sequence: isNonNegInt });
const isSvgAsImage = obj({ designId: id, reason: oneOf(['too_large', 'stylesheet'] as const) });
const isArtifact = obj({ artifactId: id, html: boundedStr(MAX_ARTIFACT_BYTES) });

const isCaptureImage = tagged<'format', CaptureImage>('format', {
  svg: () => true,
  png: fields({ scale: oneOf([1, 2, 3, null] as const) }),
});

const isKitPreview = tagged<'status', KitPreview>('status', {
  ready: fields({ artifact: isArtifact }),
  failed: fields({ diagnostics: arr(isDiagnostic, MAX_BUILD_DIAGNOSTICS) }),
});

const isKitFontFace = obj({
  family: isFontDescriptor,
  style: isFontDescriptor,
  weight: isFontDescriptor,
  unicodeRange: isFontDescriptor,
  woff2: boundedStr(MAX_SOURCE_FILE_BYTES),
});

const isLibraryItem = obj({
  itemId: id,
  name: boundedStr(MAX_FRAME_NAME_LENGTH),
  sourceCanvasId: id,
  source: obj({ designId: id, revisionId: id }),
  width: isFrameDimension,
  height: isFrameDimension,
  designSystem: isDesignSystem,
});

const isAsset = obj({
  assetId: (v) => isStr(v) && /^[0-9a-f]{64}$/.test(v),
  mediaType: oneOf(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'] as const),
  byteLength: boundedInt(1, 10 * 1024 * 1024),
  width: boundedInt(1, 8192),
  height: boundedInt(1, 8192),
});

function isSourceTree(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= MAX_SOURCE_PATHS &&
    entries.every(
      ([path, content]) =>
        boundedStr(MAX_SOURCE_PATH_LENGTH)(path) &&
        isStr(content) &&
        content.length <= MAX_SOURCE_FILE_BYTES,
    )
  );
}

const isRevisionAuthor = obj(
  {},
  (a) => a['kind'] === 'user' || (a['kind'] === 'agent' && id(a['scopeRef'])),
);
const isRevisionSummary = obj(
  {
    revisionId: id,
    version: isPosInt,
    sequence: isNonNegInt,
    author: isRevisionAuthor,
    mutationKind: oneOf(['create', 'write', 'edit', 'restore'] as const),
  },
  (v) =>
    v['state'] === 'damaged' ||
    (v['state'] === 'saved' &&
      isNonNegInt(v['createdAt']) &&
      isDesignSystem(v['designSystem']) &&
      oneOf(['ready', 'failed', 'building', 'unbuilt'] as const)(v['buildStatus'])),
);

const isDiffFileShape = obj({
  path: boundedStr(MAX_SOURCE_PATH_LENGTH),
  diff: isStr,
  truncated: isBool,
  kind: oneOf(['added', 'removed', 'modified'] as const),
});

function isRevisionDiff(value: unknown): boolean {
  if (!isRecord(value) || !id(value['from']) || !id(value['to'])) return false;
  let bytes = 0;
  return arr((file) => {
    if (!isDiffFileShape(file) || !isRecord(file) || !isStr(file['diff'])) return false;
    if (file['diff'].length > MAX_REVISION_DIFF_BYTES) return false;
    bytes += utf8.encode(file['diff']).byteLength;
    return bytes <= MAX_REVISION_DIFF_BYTES;
  }, MAX_SOURCE_PATHS * 2)(value['files']);
}

const isEditToken = obj({ name: isTokenName }, (t) =>
  t['value'] !== undefined
    ? isTokenValue(t['value']) && t['light'] === undefined && t['dark'] === undefined
    : isTokenValue(t['light']) && isTokenValue(t['dark']),
);
const isEditTokens = rec(arr(isEditToken, MAX_EDIT_TOKENS_PER_PROPERTY), MAX_EDIT_TOKEN_PROPERTIES);

const isChangeReply = fields({ change: isChange });
const isTilePngReply = fields({ png: isPngOrNone(MAX_TILE_BASE64_LENGTH) });

const isReply = tagged<'kind', CanvasReply>('kind', {
  ok: () => true,
  summaries: fields({ summaries: arr(isSummary) }),
  assets: fields({ assets: arr(isAsset) }),
  attachment: fields({
    canvasId: nullable(id),
    outdated: opt(obj({ canvasId: id, name: text })),
  }),
  canvasCreated: fields({ canvasId: id, attachedCanvasId: nullable(id) }),
  created: fields({
    created: obj({
      canvasId: id,
      frames: arr(isFrame),
      svgAsImage: opt(arr(isSvgAsImage, MAX_FRAMES_PER_CREATE)),
    }),
  }),
  written: fields({ receipt: isReceipt }),
  edited: fields({ receipt: isReceipt, landed: nullable(isOutlineNodeId) }),
  arranged: isChangeReply,
  removed: fields({ undoId: id }),
  undone: isChangeReply,
  renamed: isChangeReply,
  hiddenSet: isChangeReply,
  reordered: isChangeReply,
  annotated: isChangeReply,
  artifact: fields({ artifact: nullable(isArtifact) }),
  source: fields({ files: isSourceTree }),
  revisions: fields({ revisions: arr(isRevisionSummary, MAX_REVISION_PAGE_SIZE) }),
  revisionDiff: fields({ diff: isRevisionDiff }),
  designSystems: fields({ systems: arr(isKitSummary) }),
  designSystem: fields({ system: isKitDocument }),
  designSystemVersionContent: fields({ content: isKitVersionContent }),
  editTokens: fields({ tokens: isEditTokens }),
  designSystemVersions: fields({ versions: arr(isKitVersionEntry) }),
  designSystemSaved: fields({
    ref: isKitVersion,
    diagnostics: arr(isDiagnostic, MAX_BUILD_DIAGNOSTICS),
  }),
  kitPreview: fields({ preview: isKitPreview }),
  kitCapture: fields({ png: isPngOrNone(MAX_KIT_CAPTURE_BASE64_LENGTH) }),
  kitFonts: fields({ faces: arr(isKitFontFace, MAX_KIT_FONT_FACES) }),
  libraryItem: fields({ item: isLibraryItem }),
  libraryItems: fields({ items: arr(isLibraryItem, MAX_LIBRARY_ITEMS) }),
  libraryThumbnail: isTilePngReply,
  cover: isTilePngReply,
  removalPreview: fields({
    preview: obj({
      canvasId: id,
      name: text,
      sequence: isNonNegInt,
      attachedAppSessionIds: arr(isAppSessionId),
      activeTurnAppSessionIds: arr(isAppSessionId),
      buildingDesignIds: arr(id),
    }),
  }),
});

const isError = obj(
  { code: isErrorCode, message: text },
  (v) =>
    (v['code'] === 'layout_conflict' ? isRect(v['currentRect']) : v['currentRect'] === undefined) &&
    (v['latestVersion'] === undefined ||
      (v['code'] === 'revision_conflict' && isNonNegInt(v['latestVersion']))),
);

export const isCanvasEvent = tagged<'type', CanvasEvent>('type', {
  'canvas.summaries': fields({ summaries: arr(isSummary) }),
  'canvas.snapshot': fields({ requestId: id, snapshot: isSnapshot }),
  'canvas.change': fields({ change: isChange }),
  'canvas.captureRequest': fields({
    captureId: id,
    canvasId: id,
    designId: id,
    revisionId: id,
    image: isCaptureImage,
  }),
  'canvas.designSystemsChanged': fields({ id }),
  'canvas.result': fields({ requestId: id }, (v) =>
    v['ok'] === true ? isReply(v['reply']) : v['ok'] === false && isError(v['error']),
  ),
});
