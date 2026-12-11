import { z } from 'zod/v3';
import { figmaSeedSchema } from './figma.js';
import {
  ANNOTATION_LIMITS,
  CANVAS_LIMITS,
  hasControlCharacter,
  hasDuplicate,
  isPathData,
  MAX_BUILD_DIAGNOSTICS,
  utf8ByteLength,
} from '../constants.js';
import { appSessionIdSchema, assetIdSchema, finiteNum, nonNegInt, wireId } from './primitives.js';

const IDENTIFIER_MESSAGE = `A Canvas identifier is 1 to ${String(CANVAS_LIMITS.maxIdentifierLength)} characters of letters, digits, underscore or hyphen.`;
const FRAME_NAME_MESSAGE = `A frame name is 1 to ${String(CANVAS_LIMITS.maxFrameNameLength)} characters without control characters.`;
const COORDINATE_MESSAGE = 'Frame coordinates must be finite numbers.';
const DIMENSION_MESSAGE = `Frame width and height must be between 1 and ${String(CANVAS_LIMITS.maxFrameDimensionPx)} pixels.`;
const INSTANCE_PATH_MESSAGE = `An element instance path is 1 to ${String(CANVAS_LIMITS.maxInstancePathLength)} characters without control characters.`;
const PINNED_DESIGN_MESSAGE = `One request pins at most ${String(CANVAS_LIMITS.maxPinnedDesigns)} designs.`;
const PINNED_ELEMENT_MESSAGE = `One request pins at most ${String(CANVAS_LIMITS.maxPinnedElements)} elements.`;
const PINNED_IMAGE_MESSAGE = `One request pins at most ${String(CANVAS_LIMITS.maxPinnedImages)} reference images.`;
const SOURCE_PATH_MESSAGE =
  'A source path must be relative, use forward slashes, and stay inside the design.';
const RESERVED_PATH_MESSAGE =
  'A source path cannot use the segment __proto__, constructor or prototype.';
const PATH_COLLISION_MESSAGE =
  'Source paths and their folders must be distinct, ignoring case and Unicode normalization, and one name cannot be both a file and a folder.';
const DELETED_AND_WRITTEN_MESSAGE = 'A deleted path cannot also be written in the same change.';
const FILE_COUNT_MESSAGE = `A design holds at most ${String(CANVAS_LIMITS.maxSourceFilesPerDesign)} source files.`;
const FILE_BYTES_MESSAGE = `Each source file must stay under ${String(CANVAS_LIMITS.maxFileBytes / 1024)} KiB.`;
const TOTAL_BYTES_MESSAGE = `The source written for one design must stay under ${String(CANVAS_LIMITS.maxDesignSourceBytes / (1024 * 1024))} MiB in total.`;
const FRAME_COUNT_MESSAGE = `One create reserves 1 to ${String(CANVAS_LIMITS.maxFramesPerCreate)} frames.`;
const ARRANGE_COUNT_MESSAGE = `One arrange moves 1 to ${String(CANVAS_LIMITS.maxFramesPerArrange)} frames.`;
const ARRANGE_REPEAT_MESSAGE = 'A frame can appear only once in an arrange.';
const STYLE_COUNT_MESSAGE = `One edit sets 1 to ${String(CANVAS_LIMITS.maxStylesPerEdit)} styles.`;
const STYLE_REPEAT_MESSAGE = 'A style property can appear only once in an edit.';
const PATH_DATA_MESSAGE =
  'A path edit sets whole path data, with spaces or commas between its parts.';

const UNPAIRED_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const RESERVED_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function isSafeSourcePath(path: string): boolean {
  if (path.length === 0 || path.length > CANVAS_LIMITS.maxSourcePathLength) return false;
  if (path.includes('\\') || hasControlCharacter(path) || UNPAIRED_SURROGATE.test(path))
    return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function hasNoReservedSegment(path: string): boolean {
  return !path.split('/').some((segment) => RESERVED_PATH_SEGMENTS.has(segment));
}

function collisionKey(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

function registerPathSegments(entries: Map<string, string>, path: string): boolean {
  const segments = path.split('/');
  let key = '';
  let entry = '';
  for (const [index, segment] of segments.entries()) {
    key = key === '' ? collisionKey(segment) : `${key}/${collisionKey(segment)}`;
    entry = entry === '' ? segment : `${entry}/${segment}`;
    const kind = index === segments.length - 1 ? 'file' : 'folder';
    const named = `${kind} ${entry}`;
    const existing = entries.get(key);
    if (existing !== undefined && existing !== named) return false;
    entries.set(key, named);
  }
  return true;
}

function hasPathCollision(paths: readonly string[]): boolean {
  if (hasDuplicate(paths.map(collisionKey))) return true;
  const entries = new Map<string, string>();
  return paths.some((path) => !registerPathSegments(entries, path));
}

function totalSourceBytes(contents: Iterable<string>): number {
  let bytes = 0;
  for (const content of contents) bytes += utf8ByteLength(content);
  return bytes;
}

export const canvasIdentifierSchema = z
  .string()
  .min(1, IDENTIFIER_MESSAGE)
  .max(CANVAS_LIMITS.maxIdentifierLength, IDENTIFIER_MESSAGE)
  .regex(/^[A-Za-z0-9_-]+$/, IDENTIFIER_MESSAGE);

export const canvasNameSchema = z
  .string()
  .refine((name) => !hasControlCharacter(name), { message: FRAME_NAME_MESSAGE })
  .pipe(
    z
      .string()
      .trim()
      .min(1, FRAME_NAME_MESSAGE)
      .max(CANVAS_LIMITS.maxFrameNameLength, FRAME_NAME_MESSAGE),
  );

export const sessionCanvasIntentSchema = z
  .object({
    canvasId: canvasIdentifierSchema.nullable(),
    name: canvasNameSchema.optional(),
    mutationId: canvasIdentifierSchema,
  })
  .strict();

export const versionSchema = z.number().int().nonnegative();

export const designSystemRefSchema = z
  .object({
    id: canvasIdentifierSchema,
    version: versionSchema,
    mode: z.enum(['light', 'dark']),
  })
  .strict();

export const designSystemVersionRefSchema = z
  .object({ id: canvasIdentifierSchema, version: versionSchema })
  .strict();

export const designSystemAdherenceSchema = z.enum(['off', 'guide', 'strict']);

export const revisionRefSchema = z
  .object({
    designId: canvasIdentifierSchema,
    revisionId: canvasIdentifierSchema,
  })
  .strict();

export const designRefSchema = z
  .object({
    designId: canvasIdentifierSchema,
    revisionId: canvasIdentifierSchema.nullable(),
  })
  .strict();

export const elementRefSchema = z
  .object({
    designId: canvasIdentifierSchema,
    revisionId: canvasIdentifierSchema,
    elementId: canvasIdentifierSchema,
    instancePath: z
      .string()
      .min(1, INSTANCE_PATH_MESSAGE)
      .max(CANVAS_LIMITS.maxInstancePathLength, INSTANCE_PATH_MESSAGE)
      .refine((path) => !hasControlCharacter(path), { message: INSTANCE_PATH_MESSAGE }),
  })
  .strict();

export const canvasTurnContextSchema = z
  .object({
    designs: z.array(designRefSchema).max(CANVAS_LIMITS.maxPinnedDesigns, PINNED_DESIGN_MESSAGE),
    elements: z
      .array(elementRefSchema)
      .max(CANVAS_LIMITS.maxPinnedElements, PINNED_ELEMENT_MESSAGE),
    designSystem: designSystemRefSchema,
    images: z
      .array(z.object({ assetId: assetIdSchema }).strict())
      .max(CANVAS_LIMITS.maxPinnedImages, PINNED_IMAGE_MESSAGE)
      .optional(),
  })
  .strict();

export const canvasSeedSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('revision'),
      canvasId: canvasIdentifierSchema,
      revision: revisionRefSchema,
    })
    .strict(),
  z.object({ kind: z.literal('library'), itemId: canvasIdentifierSchema }).strict(),
  z.object({ kind: z.literal('svg'), assetId: assetIdSchema }).strict(),
  figmaSeedSchema,
  z
    .object({
      kind: z.literal('component'),
      entry: z.string().trim().min(1).max(80),
      props: z
        .array(z.object({ name: z.string().max(80), value: z.string().max(40) }).strict())
        .max(8)
        .refine((picks) => !hasDuplicate(picks.map((pick) => pick.name)), {
          message: 'A component seed picks each prop once',
        }),
    })
    .strict(),
]);

const coordinateSchema = z
  .number({ invalid_type_error: COORDINATE_MESSAGE })
  .finite(COORDINATE_MESSAGE);
export const dimensionPxSchema = z
  .number({ invalid_type_error: DIMENSION_MESSAGE })
  .finite(DIMENSION_MESSAGE)
  .positive(DIMENSION_MESSAGE)
  .max(CANVAS_LIMITS.maxFrameDimensionPx, DIMENSION_MESSAGE);

export const frameRectSchema = z
  .object({
    x: coordinateSchema,
    y: coordinateSchema,
    width: dimensionPxSchema,
    height: dimensionPxSchema,
  })
  .strict();

export const wireRectSchema = z.object({
  x: finiteNum,
  y: finiteNum,
  width: finiteNum,
  height: finiteNum,
});

export const sourcePathSchema = z
  .string()
  .refine(isSafeSourcePath, { message: SOURCE_PATH_MESSAGE })
  .refine(hasNoReservedSegment, { message: RESERVED_PATH_MESSAGE });

export const sourceElementSchema = z
  .object({
    elementId: canvasIdentifierSchema,
    file: sourcePathSchema,
    start: z.number().int().nonnegative().max(CANVAS_LIMITS.maxFileBytes),
    end: z.number().int().nonnegative().max(CANVAS_LIMITS.maxFileBytes),
    line: z.number().int().positive().max(CANVAS_LIMITS.maxFileBytes),
    tagName: z.string().min(1).max(CANVAS_LIMITS.maxFileBytes),
    component: z.string().min(1).max(CANVAS_LIMITS.maxFileBytes).nullable(),
    editability: z.enum(['literal', 'computed', 'shared']),
  })
  .strict()
  .refine((element) => element.end > element.start);

export const outlineNodeIdSchema = z.string().regex(/^[0-9a-f]{16}$/);

const outlineLabelSchema = z
  .string()
  .min(1)
  .max(CANVAS_LIMITS.maxOutlineLabelCodePoints * 2)
  .refine(
    (label) =>
      !/[\r\n]/.test(label) && Array.from(label).length <= CANVAS_LIMITS.maxOutlineLabelCodePoints,
  );

function isForest(nodes: readonly { nodeId: string; parentId: string | null }[]): boolean {
  const seen = new Set<string>();
  for (const { nodeId, parentId } of nodes) {
    if (seen.has(nodeId) || (parentId !== null && !seen.has(parentId))) return false;
    seen.add(nodeId);
  }
  return true;
}

export const outlineNodeSchema = z
  .object({
    nodeId: outlineNodeIdSchema,
    parentId: outlineNodeIdSchema.nullable(),
    kind: z.enum(['element', 'instance', 'repeat', 'condition']),
    name: outlineLabelSchema,
    text: outlineLabelSchema.nullable(),
    elementId: canvasIdentifierSchema.nullable(),
    lock: z.enum(['repeated', 'shared', 'computed', 'kit']).nullable(),
    free: z.boolean(),
    contentFromProps: z.boolean(),
    visibility: z.enum(['shown', 'hidden', 'computed', 'display', 'attribute']),
  })
  .strict()
  .refine(
    (node) =>
      (node.kind === 'element') === (node.elementId !== null) &&
      (node.text === null || node.kind === 'element') &&
      (node.visibility === 'shown' || node.kind === 'element'),
  );

export const sourceOutlineSchema = z
  .object({
    nodes: z
      .array(outlineNodeSchema)
      .max(CANVAS_LIMITS.maxSourceElements)
      .refine(isForest, 'Each outline row needs its own id and must follow the row that holds it.'),
    truncated: z.boolean(),
  })
  .strict();

export const sourceFileSchema = z
  .string()
  .refine((content) => utf8ByteLength(content) <= CANVAS_LIMITS.maxFileBytes, {
    message: FILE_BYTES_MESSAGE,
  });

export function boundedSourceFilesSchema(maxFiles: number, countMessage: string) {
  return z
    .record(sourcePathSchema, sourceFileSchema)
    .refine((files) => Object.keys(files).length <= maxFiles, { message: countMessage })
    .refine((files) => !hasPathCollision(Object.keys(files)), { message: PATH_COLLISION_MESSAGE })
    .refine(
      (files) => totalSourceBytes(Object.values(files)) <= CANVAS_LIMITS.maxDesignSourceBytes,
      { message: TOTAL_BYTES_MESSAGE },
    );
}

export const sourceFilesSchema = boundedSourceFilesSchema(
  CANVAS_LIMITS.maxSourceFilesPerDesign,
  FILE_COUNT_MESSAGE,
);

const deletedPathsSchema = z
  .array(sourcePathSchema)
  .max(CANVAS_LIMITS.maxSourceFilesPerDesign, FILE_COUNT_MESSAGE)
  .refine((paths) => !hasPathCollision(paths), { message: PATH_COLLISION_MESSAGE });

export const createFramesInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    placeBeside: z.object({ designId: canvasIdentifierSchema }).strict().optional(),
    frames: z
      .array(
        z
          .object({
            name: canvasNameSchema,
            width: dimensionPxSchema,
            height: dimensionPxSchema,
            designSystem: designSystemRefSchema.describe(
              'The design system the frame builds with, as { id, version, mode }: the turn’s selected one, pinned.designSystem in canvas_read, unless the user asked for another.',
            ),
            seed: canvasSeedSchema
              .optional()
              .describe(
                'Where the frame’s first source comes from instead of an empty frame. revision: a revision on this canvas. library: a library item the user named, by itemId. svg: an SVG canvas_import_image returned, by assetId, as a vector frame. component: an entry of the frame’s design system catalog, by name, with props set to options design_system_read lists for it.',
              ),
            variantOf: canvasIdentifierSchema.optional(),
          })
          .strict(),
      )
      .min(1, FRAME_COUNT_MESSAGE)
      .max(CANVAS_LIMITS.maxFramesPerCreate, FRAME_COUNT_MESSAGE),
  })
  .strict();

export const writeFilesInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    designId: canvasIdentifierSchema,
    expectedRevisionId: canvasIdentifierSchema.nullable(),
    files: sourceFilesSchema,
    deletedPaths: deletedPathsSchema,
    designSystem: designSystemRefSchema.optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    input.deletedPaths.forEach((path, index) => {
      if (!Object.hasOwn(input.files, path)) return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['deletedPaths', index],
        message: DELETED_AND_WRITTEN_MESSAGE,
      });
    });
  });

export const revisionPageSchema = z
  .object({
    limit: z.number().int().min(1).max(CANVAS_LIMITS.maxRevisionPageSize),
    before: z.number().int().nonnegative().optional(),
  })
  .strict();

export const switchRevisionInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    designId: canvasIdentifierSchema,
    revisionId: canvasIdentifierSchema,
    expectedRevisionId: canvasIdentifierSchema.nullable(),
  })
  .strict();

export function mergedRevisionViolation(files: ReadonlyMap<string, string>): string | null {
  if (files.size > CANVAS_LIMITS.maxSourceFilesPerDesign) return FILE_COUNT_MESSAGE;
  if (hasPathCollision([...files.keys()])) return PATH_COLLISION_MESSAGE;
  return totalSourceBytes(files.values()) > CANVAS_LIMITS.maxDesignSourceBytes
    ? TOTAL_BYTES_MESSAGE
    : null;
}

export const arrangeFramesInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    frames: z
      .array(
        z
          .object({
            designId: canvasIdentifierSchema,
            expectedLayoutVersion: versionSchema,
            rect: frameRectSchema,
          })
          .strict(),
      )
      .min(1, ARRANGE_COUNT_MESSAGE)
      .max(CANVAS_LIMITS.maxFramesPerArrange, ARRANGE_COUNT_MESSAGE)
      .refine((frames) => !hasDuplicate(frames.map((frame) => frame.designId)), {
        message: ARRANGE_REPEAT_MESSAGE,
      }),
  })
  .strict();

export const removeFramesInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    designIds: z
      .array(canvasIdentifierSchema)
      .min(1)
      .max(CANVAS_LIMITS.maxFramesPerRemoval)
      .refine((ids) => !hasDuplicate(ids), {
        message: 'A frame can be removed only once per change.',
      }),
  })
  .strict();

export const undoRemovalInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    undoId: canvasIdentifierSchema,
  })
  .strict();

export const renameFrameInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    designId: canvasIdentifierSchema,
    name: canvasNameSchema,
    expectedManifestVersion: versionSchema,
  })
  .strict();

export const setFrameHiddenInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    designId: canvasIdentifierSchema,
    hidden: z.boolean(),
    expectedManifestVersion: versionSchema,
  })
  .strict();

export const stackingOrderSchema = z
  .array(canvasIdentifierSchema)
  .min(1)
  .refine((ids) => !hasDuplicate(ids), { message: 'A reorder names each frame once.' });

export const reorderFramesInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    designIds: stackingOrderSchema,
  })
  .strict();

export const styleValueSchema = z
  .object({ property: z.string().min(1).max(64), value: z.string().min(1).max(128) })
  .strict();

export const elementStylesSchema = z
  .array(styleValueSchema)
  .min(1, STYLE_COUNT_MESSAGE)
  .max(CANVAS_LIMITS.maxStylesPerEdit, STYLE_COUNT_MESSAGE)
  .refine((styles) => !hasDuplicate(styles.map((style) => style.property)), {
    message: STYLE_REPEAT_MESSAGE,
  });

export const layerRefSchema = revisionRefSchema.extend({ nodeId: outlineNodeIdSchema });

export const layerChangeSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('move'),
      parentId: outlineNodeIdSchema,
      beforeId: outlineNodeIdSchema.nullable(),
    })
    .strict(),
  z.object({ kind: z.literal('remove') }).strict(),
  z.object({ kind: z.literal('duplicate') }).strict(),
  z.object({ kind: z.literal('hide'), hidden: z.boolean() }).strict(),
]);

export const editElementInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    edit: z.union([
      z
        .object({
          element: elementRefSchema,
          change: z.discriminatedUnion('kind', [
            z.object({ kind: z.literal('text'), value: sourceFileSchema }).strict(),
            z.object({ kind: z.literal('style'), styles: elementStylesSchema }).strict(),
            z.object({ kind: z.literal('image'), assetId: canvasIdentifierSchema }).strict(),
            z
              .object({
                kind: z.literal('path'),
                d: z.string().refine(isPathData, { message: PATH_DATA_MESSAGE }),
              })
              .strict(),
          ]),
        })
        .strict(),
      z.object({ layer: layerRefSchema, change: layerChangeSchema }).strict(),
    ]),
  })
  .strict();

export const canvasDiagnosticSchema = z
  .object({
    code: z.string().min(1).max(64),
    message: z.string().min(1).max(2048),
    file: z
      .string()
      .max(CANVAS_LIMITS.maxSourcePathLength + 64)
      .optional(),
    line: nonNegInt.optional(),
    column: nonNegInt.optional(),
  })
  .strict();

export const canvasBuildStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending'), generation: nonNegInt }),
  z.object({ status: z.literal('building'), revisionId: wireId, generation: nonNegInt }),
  z.object({
    status: z.literal('ready'),
    revisionId: wireId,
    artifactId: wireId,
    elements: z.array(sourceElementSchema).max(CANVAS_LIMITS.maxSourceElements),
    outline: sourceOutlineSchema,
    diagnostics: z.array(canvasDiagnosticSchema).max(MAX_BUILD_DIAGNOSTICS),
    generation: nonNegInt,
  }),
  z.object({
    status: z.literal('failed'),
    revisionId: wireId,
    diagnostics: z.array(canvasDiagnosticSchema).max(MAX_BUILD_DIAGNOSTICS),
    lastWorkingRevisionId: wireId.nullable(),
    generation: nonNegInt,
  }),
  z.object({
    status: z.literal('cancelled'),
    revisionId: wireId.nullable(),
    generation: nonNegInt,
  }),
]);

export function isBuild(value: unknown): boolean {
  return canvasBuildStateSchema.safeParse(value).success;
}

const ANNOTATION_COLORS = ['ink', 'red', 'orange', 'yellow', 'green', 'blue', 'violet'] as const;
const ANN_COORDINATE_MESSAGE = `Annotation coordinates must be finite numbers within ${String(ANNOTATION_LIMITS.maxCoordinatePx)} board pixels of the origin.`;
const ANN_DIMENSION_MESSAGE = `Annotation width and height must be above 0 and at most ${String(ANNOTATION_LIMITS.maxDimensionPx)} pixels.`;
const ANN_TEXT_MESSAGE = `Annotation text is 1 to ${String(ANNOTATION_LIMITS.maxTextLength)} characters without control characters other than line breaks.`;
const ANN_PATH_MESSAGE = `A freehand path has 2 to ${String(ANNOTATION_LIMITS.maxDrawnPathPoints)} points.`;
const ANN_UPSERT_COUNT_MESSAGE = `One annotate adds or changes at most ${String(ANNOTATION_LIMITS.maxUpsertsPerChange)} annotations.`;
const ANN_DELETE_COUNT_MESSAGE = `One annotate removes at most ${String(ANNOTATION_LIMITS.maxDeletesPerChange)} annotations.`;
const ANN_EMPTY_CHANGE_MESSAGE = 'An annotate adds, changes or removes at least one annotation.';
const ANN_REPEAT_MESSAGE = 'An annotation can appear only once in an annotate.';

function isPlainText(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

function toLineFeeds(value: string): string {
  return value.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

const annCoordinateSchema = z
  .number({ invalid_type_error: ANN_COORDINATE_MESSAGE })
  .finite(ANN_COORDINATE_MESSAGE)
  .min(-ANNOTATION_LIMITS.maxCoordinatePx, ANN_COORDINATE_MESSAGE)
  .max(ANNOTATION_LIMITS.maxCoordinatePx, ANN_COORDINATE_MESSAGE);
const annDimensionSchema = z
  .number({ invalid_type_error: ANN_DIMENSION_MESSAGE })
  .finite(ANN_DIMENSION_MESSAGE)
  .positive(ANN_DIMENSION_MESSAGE)
  .max(ANNOTATION_LIMITS.maxDimensionPx, ANN_DIMENSION_MESSAGE);

export const annotationColorSchema = z.enum(ANNOTATION_COLORS);
export const annotationPointSchema = z
  .object({ x: annCoordinateSchema, y: annCoordinateSchema })
  .strict();
export const annotationRectSchema = z
  .object({
    x: annCoordinateSchema,
    y: annCoordinateSchema,
    width: annDimensionSchema,
    height: annDimensionSchema,
  })
  .strict();

const annTextSchema = z
  .string()
  .min(1, ANN_TEXT_MESSAGE)
  .max(ANNOTATION_LIMITS.maxTextLength, ANN_TEXT_MESSAGE)
  .refine(isPlainText, ANN_TEXT_MESSAGE)
  .transform(toLineFeeds);

export const annotationAuthorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user') }).strict(),
  z.object({ kind: z.literal('agent'), chatId: appSessionIdSchema }).strict(),
]);

function annotationSchemaWith<Stamp extends z.ZodRawShape>(stamp: Stamp) {
  const common = { id: canvasIdentifierSchema, color: annotationColorSchema, ...stamp };
  return z.discriminatedUnion('kind', [
    z.object({ ...common, kind: z.enum(['rect', 'ellipse']), rect: annotationRectSchema }).strict(),
    z
      .object({
        ...common,
        kind: z.enum(['text', 'note']),
        rect: annotationRectSchema,
        text: annTextSchema,
      })
      .strict(),
    z
      .object({
        ...common,
        kind: z.literal('line'),
        points: z.array(annotationPointSchema).length(2),
        arrowStart: z.boolean(),
        arrowEnd: z.boolean(),
      })
      .strict(),
    z
      .object({
        ...common,
        kind: z.literal('path'),
        points: z
          .array(annotationPointSchema)
          .min(2, ANN_PATH_MESSAGE)
          .max(ANNOTATION_LIMITS.maxDrawnPathPoints, ANN_PATH_MESSAGE),
      })
      .strict(),
  ]);
}

export const annotationDraftSchema = annotationSchemaWith({});
export const annotationSchema = annotationSchemaWith({
  author: annotationAuthorSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const annotateCanvasInputSchema = z
  .object({
    mutationId: canvasIdentifierSchema,
    expectedAnnotationsVersion: z.number().int().nonnegative(),
    upserts: z
      .array(annotationDraftSchema)
      .max(ANNOTATION_LIMITS.maxUpsertsPerChange, ANN_UPSERT_COUNT_MESSAGE),
    deletes: z
      .array(canvasIdentifierSchema)
      .max(ANNOTATION_LIMITS.maxDeletesPerChange, ANN_DELETE_COUNT_MESSAGE),
  })
  .strict()
  .superRefine((input, ctx) => {
    const ids = [...input.upserts.map((draft) => draft.id), ...input.deletes];
    if (ids.length === 0)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: ANN_EMPTY_CHANGE_MESSAGE });
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: ANN_REPEAT_MESSAGE });
  });

export const annotationChangeSchema = z.object({
  version: nonNegInt,
  upserted: z.array(annotationSchema).max(ANNOTATION_LIMITS.maxUpsertsPerChange),
  removedIds: z.array(wireId).max(ANNOTATION_LIMITS.maxDeletesPerChange),
});
