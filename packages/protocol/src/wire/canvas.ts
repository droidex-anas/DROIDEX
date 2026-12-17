import { z } from 'zod/v3';
import {
  ANNOTATION_LIMITS,
  CANVAS_LIMITS,
  MAX_BUILD_DIAGNOSTICS,
  MAX_FRAME_NAME_LENGTH,
  MAX_KIT_CAPTURE_BASE64_LENGTH,
  MAX_REVISION_PAGE_SIZE,
  MAX_SOURCE_FILE_BYTES,
  MAX_TILE_BASE64_LENGTH,
  utf8ByteLength,
} from '../constants.js';
import {
  appSessionIdSchema,
  assetIdSchema,
  boundedInt,
  boundedStr,
  finiteNum,
  nonNegInt,
  posInt,
  wireId,
  wireText,
} from './primitives.js';
import {
  annotationChangeSchema,
  annotationSchema,
  canvasBuildStateSchema,
  canvasDiagnosticSchema,
  designSystemAdherenceSchema,
  designSystemRefSchema,
  outlineNodeIdSchema,
  stackingOrderSchema,
  wireRectSchema,
} from './canvasCore.js';
import {
  kitDocumentSchema,
  kitSummarySchema,
  kitVersionContentSchema,
  kitVersionEntrySchema,
  tokenNameSchema,
  tokenValueSchema,
} from './canvasDocument.js';

const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
const MAX_LIBRARY_ITEMS = 50;
const MAX_KIT_FONT_FACES = 16;
const MAX_FONT_DESCRIPTOR_LENGTH = 1024;
const MAX_EDIT_TOKEN_PROPERTIES = 64;
const MAX_EDIT_TOKENS_PER_PROPERTY = 256;

const frameDimensionSchema = finiteNum.positive().max(CANVAS_LIMITS.maxFrameDimensionPx);
const pngOrNone = (maxLength: number) => z.string().max(maxLength).nullable();
const fontDescriptorSchema = boundedStr(MAX_FONT_DESCRIPTOR_LENGTH);

export const canvasErrorCodeSchema = z.enum([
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

export const changedFrameSchema = z.object({
  designId: wireId,
  name: wireText,
  rect: wireRectSchema,
  layoutVersion: nonNegInt,
  manifestVersion: nonNegInt,
  revisionId: wireId.nullable(),
  designSystem: designSystemRefSchema,
  variantOf: wireId.nullable(),
  seededRevisionId: wireId.nullable(),
  hidden: z.boolean(),
});

export const canvasFrameSchema = changedFrameSchema.extend({ build: canvasBuildStateSchema });
export const frameBuildSchema = z.object({ designId: wireId, build: canvasBuildStateSchema });

export const canvasSummarySchema = z.object({
  canvasId: wireId,
  name: wireText,
  updatedAt: nonNegInt,
  designCount: nonNegInt,
  attachedAppSessionIds: z.array(appSessionIdSchema),
  designSystemAdherence: designSystemAdherenceSchema,
});

export const canvasSnapshotSchema = z.object({
  canvasId: wireId,
  sequence: nonNegInt,
  frames: z.array(canvasFrameSchema),
  annotationsVersion: nonNegInt,
  annotations: z.array(annotationSchema).max(ANNOTATION_LIMITS.maxAnnotationsPerCanvas),
});

export const canvasChangeSchema = z.object({
  canvasId: wireId,
  sequence: nonNegInt,
  frames: z.array(changedFrameSchema),
  builds: z.array(frameBuildSchema),
  removedDesignIds: z.array(wireId),
  annotations: annotationChangeSchema.optional(),
  order: stackingOrderSchema.optional(),
});

export const writeReceiptSchema = z.object({
  designId: wireId,
  revisionId: wireId,
  sequence: nonNegInt,
});

const svgAsImageSchema = z.object({
  designId: wireId,
  reason: z.enum(['too_large', 'stylesheet']),
});

export const previewArtifactSchema = z.object({
  artifactId: wireId,
  html: boundedStr(MAX_ARTIFACT_BYTES),
});

export const captureImageSchema = z.discriminatedUnion('format', [
  z.object({ format: z.literal('svg') }),
  z.object({
    format: z.literal('png'),
    scale: z.union([z.literal(1), z.literal(2), z.literal(3), z.null()]),
  }),
]);

export const kitPreviewSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ready'), artifact: previewArtifactSchema }),
  z.object({
    status: z.literal('failed'),
    diagnostics: z.array(canvasDiagnosticSchema).max(MAX_BUILD_DIAGNOSTICS),
  }),
]);

export const kitFontFaceSchema = z.object({
  family: fontDescriptorSchema,
  style: fontDescriptorSchema,
  weight: fontDescriptorSchema,
  unicodeRange: fontDescriptorSchema,
  woff2: boundedStr(MAX_SOURCE_FILE_BYTES),
});

export const libraryItemSchema = z.object({
  itemId: wireId,
  name: boundedStr(MAX_FRAME_NAME_LENGTH),
  sourceCanvasId: wireId,
  source: z.object({ designId: wireId, revisionId: wireId }),
  width: frameDimensionSchema,
  height: frameDimensionSchema,
  designSystem: designSystemRefSchema,
});

export const ownedAssetSchema = z.object({
  assetId: assetIdSchema,
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']),
  byteLength: boundedInt(1, 10 * 1024 * 1024),
  width: boundedInt(1, 8192),
  height: boundedInt(1, 8192),
});

const wireSourceTreeSchema = z
  .record(boundedStr(CANVAS_LIMITS.maxSourcePathLength), z.string().max(MAX_SOURCE_FILE_BYTES))
  .refine((tree) => Object.keys(tree).length <= CANVAS_LIMITS.maxSourceFilesPerDesign);

const revisionAuthorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user') }),
  z.object({ kind: z.literal('agent'), scopeRef: wireId }),
]);

const revisionCommitFields = {
  revisionId: wireId,
  version: posInt,
  sequence: nonNegInt,
  author: revisionAuthorSchema,
  mutationKind: z.enum(['create', 'write', 'edit', 'restore']),
};

export const revisionSummarySchema = z.discriminatedUnion('state', [
  z.object({ ...revisionCommitFields, state: z.literal('damaged') }),
  z.object({
    ...revisionCommitFields,
    state: z.literal('saved'),
    createdAt: nonNegInt,
    designSystem: designSystemRefSchema,
    buildStatus: z.enum(['ready', 'failed', 'building', 'unbuilt']),
  }),
]);

const diffFileSchema = z.object({
  path: boundedStr(CANVAS_LIMITS.maxSourcePathLength),
  diff: z.string().max(CANVAS_LIMITS.maxRevisionDiffBytes),
  truncated: z.boolean(),
  kind: z.enum(['added', 'removed', 'modified']),
});

export const revisionDiffSchema = z.object({
  from: wireId,
  to: wireId,
  files: z
    .array(diffFileSchema)
    .max(CANVAS_LIMITS.maxSourceFilesPerDesign * 2)
    .refine((files) => {
      let bytes = 0;
      for (const file of files) {
        bytes += utf8ByteLength(file.diff);
        if (bytes > CANVAS_LIMITS.maxRevisionDiffBytes) return false;
      }
      return true;
    }),
});

export const editTokenSchema = z.union([
  z.object({ name: tokenNameSchema, value: tokenValueSchema }).strict(),
  z.object({ name: tokenNameSchema, light: tokenValueSchema, dark: tokenValueSchema }).strict(),
]);

const editTokensSchema = z
  .record(z.string(), z.array(editTokenSchema).max(MAX_EDIT_TOKENS_PER_PROPERTY))
  .refine((tokens) => Object.keys(tokens).length <= MAX_EDIT_TOKEN_PROPERTIES);

export const canvasRemovalPreviewSchema = z.object({
  canvasId: wireId,
  name: wireText,
  sequence: nonNegInt,
  attachedAppSessionIds: z.array(appSessionIdSchema),
  activeTurnAppSessionIds: z.array(appSessionIdSchema),
  buildingDesignIds: z.array(wireId),
});

export const createFramesResultSchema = z.object({
  canvasId: wireId,
  frames: z.array(canvasFrameSchema),
  svgAsImage: z.array(svgAsImageSchema).max(CANVAS_LIMITS.maxFramesPerCreate).optional(),
});

export const canvasReplySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ok') }),
  z.object({ kind: z.literal('summaries'), summaries: z.array(canvasSummarySchema) }),
  z.object({ kind: z.literal('assets'), assets: z.array(ownedAssetSchema) }),
  z.object({
    kind: z.literal('attachment'),
    canvasId: wireId.nullable(),
    outdated: z.object({ canvasId: wireId, name: wireText }).optional(),
  }),
  z.object({
    kind: z.literal('canvasCreated'),
    canvasId: wireId,
    attachedCanvasId: wireId.nullable(),
  }),
  z.object({ kind: z.literal('created'), created: createFramesResultSchema }),
  z.object({ kind: z.literal('written'), receipt: writeReceiptSchema }),
  z.object({
    kind: z.literal('edited'),
    receipt: writeReceiptSchema,
    landed: outlineNodeIdSchema.nullable(),
  }),
  z.object({ kind: z.literal('arranged'), change: canvasChangeSchema }),
  z.object({ kind: z.literal('removed'), undoId: wireId }),
  z.object({ kind: z.literal('undone'), change: canvasChangeSchema }),
  z.object({ kind: z.literal('renamed'), change: canvasChangeSchema }),
  z.object({ kind: z.literal('hiddenSet'), change: canvasChangeSchema }),
  z.object({ kind: z.literal('reordered'), change: canvasChangeSchema }),
  z.object({ kind: z.literal('annotated'), change: canvasChangeSchema }),
  z.object({ kind: z.literal('artifact'), artifact: previewArtifactSchema.nullable() }),
  z.object({ kind: z.literal('source'), files: wireSourceTreeSchema }),
  z.object({
    kind: z.literal('revisions'),
    revisions: z.array(revisionSummarySchema).max(MAX_REVISION_PAGE_SIZE),
  }),
  z.object({ kind: z.literal('revisionDiff'), diff: revisionDiffSchema }),
  z.object({ kind: z.literal('designSystems'), systems: z.array(kitSummarySchema) }),
  z.object({ kind: z.literal('designSystem'), system: kitDocumentSchema }),
  z.object({ kind: z.literal('designSystemVersionContent'), content: kitVersionContentSchema }),
  z.object({ kind: z.literal('editTokens'), tokens: editTokensSchema }),
  z.object({
    kind: z.literal('designSystemVersions'),
    versions: z.array(kitVersionEntrySchema),
  }),
  z.object({
    kind: z.literal('designSystemSaved'),
    ref: z.object({ id: wireId, version: nonNegInt }),
    diagnostics: z.array(canvasDiagnosticSchema).max(MAX_BUILD_DIAGNOSTICS),
  }),
  z.object({ kind: z.literal('kitPreview'), preview: kitPreviewSchema }),
  z.object({ kind: z.literal('kitCapture'), png: pngOrNone(MAX_KIT_CAPTURE_BASE64_LENGTH) }),
  z.object({
    kind: z.literal('kitFonts'),
    faces: z.array(kitFontFaceSchema).max(MAX_KIT_FONT_FACES),
  }),
  z.object({ kind: z.literal('libraryItem'), item: libraryItemSchema }),
  z.object({
    kind: z.literal('libraryItems'),
    items: z.array(libraryItemSchema).max(MAX_LIBRARY_ITEMS),
  }),
  z.object({ kind: z.literal('libraryThumbnail'), png: pngOrNone(MAX_TILE_BASE64_LENGTH) }),
  z.object({ kind: z.literal('cover'), png: pngOrNone(MAX_TILE_BASE64_LENGTH) }),
  z.object({ kind: z.literal('removalPreview'), preview: canvasRemovalPreviewSchema }),
]);

export const canvasErrorSchema = z
  .object({
    code: canvasErrorCodeSchema,
    message: wireText,
    currentRect: wireRectSchema.optional(),
    latestVersion: nonNegInt.optional(),
  })
  .refine(
    (err) =>
      (err.code === 'layout_conflict'
        ? err.currentRect !== undefined
        : err.currentRect === undefined) &&
      (err.latestVersion === undefined || err.code === 'revision_conflict'),
  );

export const canvasEventSchema = z.union([
  z.object({ type: z.literal('canvas.summaries'), summaries: z.array(canvasSummarySchema) }),
  z.object({
    type: z.literal('canvas.snapshot'),
    requestId: wireId,
    snapshot: canvasSnapshotSchema,
  }),
  z.object({ type: z.literal('canvas.change'), change: canvasChangeSchema }),
  z.object({
    type: z.literal('canvas.captureRequest'),
    captureId: wireId,
    canvasId: wireId,
    designId: wireId,
    revisionId: wireId,
    image: captureImageSchema,
  }),
  z.object({ type: z.literal('canvas.designSystemsChanged'), id: wireId }),
  z.object({
    type: z.literal('canvas.result'),
    requestId: wireId,
    ok: z.literal(true),
    reply: canvasReplySchema,
  }),
  z.object({
    type: z.literal('canvas.result'),
    requestId: wireId,
    ok: z.literal(false),
    error: canvasErrorSchema,
  }),
]);

export function isCanvasEvent(value: unknown): value is z.infer<typeof canvasEventSchema> {
  return canvasEventSchema.safeParse(value).success;
}
