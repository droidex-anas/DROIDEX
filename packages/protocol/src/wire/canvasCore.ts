import { z } from 'zod/v3';
import {
  ANNOTATION_LIMITS,
  CANVAS_LIMITS,
  hasControlCharacter,
  hasDuplicate,
  MAX_BUILD_DIAGNOSTICS,
} from '../constants.js';
import { appSessionIdSchema, finiteNum, nonNegInt, wireId } from './primitives.js';

const IDENTIFIER_MESSAGE = `A Canvas identifier is 1 to ${String(CANVAS_LIMITS.maxIdentifierLength)} characters of letters, digits, underscore or hyphen.`;
const SOURCE_PATH_MESSAGE =
  'A source path must be relative, use forward slashes, and stay inside the design.';
const RESERVED_PATH_MESSAGE =
  'A source path cannot use the segment __proto__, constructor or prototype.';

const UNPAIRED_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const RESERVED_PATH_SEGMENTS: ReadonlySet<string> = /* @__PURE__ */ new Set([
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

export const canvasIdentifierSchema = z
  .string()
  .min(1, IDENTIFIER_MESSAGE)
  .max(CANVAS_LIMITS.maxIdentifierLength, IDENTIFIER_MESSAGE)
  .regex(/^[A-Za-z0-9_-]+$/, IDENTIFIER_MESSAGE);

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

export const stackingOrderSchema = z
  .array(canvasIdentifierSchema)
  .min(1)
  .refine((ids) => !hasDuplicate(ids), { message: 'A reorder names each frame once.' });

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

export const annotationChangeSchema = z.object({
  version: nonNegInt,
  upserted: z.array(annotationSchema).max(ANNOTATION_LIMITS.maxUpsertsPerChange),
  removedIds: z.array(wireId).max(ANNOTATION_LIMITS.maxDeletesPerChange),
});
