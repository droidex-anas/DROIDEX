// The argument schemas of the canvas MCP tools. Every tool runs under the
// current turn's lease; scopeId is optional and only names one of its leases.

import { z } from 'zod';
import { kitSaveShape } from './canvasMcpDesignSystemSave.js';
import { annotateCanvasInputSchema } from './canvasAnnotationSchema.js';
import { elementStylesSchema } from './elementEditSchema.js';
import { removeFramesInputSchema } from './frameEditSchema.js';
import { catalogNameSchema } from './kitCatalog.js';
import { MAX_PROJECT_PATH_LENGTH } from './projectPaths.js';
import {
  CANVAS_LIMITS,
  canvasIdentifierSchema,
  createFramesInputSchema,
  designSystemRefSchema,
  frameRectSchema,
  hasDuplicate,
  sourceFileSchema,
  versionSchema,
  writeFilesInputSchema,
} from './schema.js';

const scopeShape = {
  scopeId: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('Leave it out to act in the current turn. Never invent one.'),
};
export const scopeArgumentSchema = z.object(scopeShape).passthrough();

const mutationIdSchema = canvasIdentifierSchema.describe(
  'A new id for each change; resend the same id only to retry a lost reply.',
);

const pageSchema = z.number().int().min(0).max(100_000);
const projectPathSchema = z.string().min(1).max(MAX_PROJECT_PATH_LENGTH);
const designIdsSchema = (max: number) =>
  z
    .array(canvasIdentifierSchema)
    .min(1)
    .max(max)
    .refine((ids) => !hasDuplicate(ids), 'Name each frame once.');

export const readSchema = z
  .object({
    ...scopeShape,
    offset: pageSchema.default(0).describe('The first frame to list, for a board of many frames.'),
    limit: z.number().int().min(1).max(32).default(32).describe('How many frames to list.'),
  })
  .strict();

export const sourceShape = {
  ...scopeShape,
  designId: canvasIdentifierSchema,
  revisionId: canvasIdentifierSchema
    .optional()
    .describe('An earlier revision of this frame to read; the current one when left out.'),
  elementId: canvasIdentifierSchema
    .optional()
    .describe('One picked element of the current build: answers only the lines that write it.'),
  paths: z
    .array(z.string().min(1).max(256))
    .min(1)
    .max(16)
    .optional()
    .describe('The files to read; every file when left out.'),
};
export const sourceSchema = z
  .object(sourceShape)
  .strict()
  .refine((input) => !(input.elementId && input.paths), 'Name elementId or paths, not both.');

export const viewSchema = z.object({ ...scopeShape, designIds: designIdsSchema(4) }).strict();

const createShape = {
  ...createFramesInputSchema.shape,
  ...scopeShape,
  mutationId: mutationIdSchema,
  frames: createFramesInputSchema.shape.frames.describe(
    'One to four frames, each sized in CSS pixels for its deliverable: Phone 393×852, Tablet 768×1024, Desktop 1440×900; A4 794×1123, A3 1123×1587, Letter 816×1056, Poster 1728×2304; Square 1080×1080, Portrait 1080×1350, Story 1080×1920, Landscape 1200×630; Logo 512×512, Wide logo 1024×320, Icon 256×256.',
  ),
};
export const createSchema = z.object(createShape).strict();

const writeFields = writeFilesInputSchema.innerType().shape;
export const writeShape = {
  ...writeFields,
  ...scopeShape,
  mutationId: mutationIdSchema,
  expectedRevisionId: writeFields.expectedRevisionId.describe(
    'The frame’s current revisionId, or null for a frame with no source yet.',
  ),
  deletedPaths: writeFields.deletedPaths
    .default([])
    .describe('Files of the current revision to delete.'),
};
export const writeSchema = z.object(writeShape).strict();

export const editShape = {
  ...scopeShape,
  mutationId: mutationIdSchema,
  designId: canvasIdentifierSchema,
  elementId: canvasIdentifierSchema.describe('A picked element’s id, as canvas_read lists it.'),
  text: sourceFileSchema.optional().describe('The element’s new text.'),
  styles: elementStylesSchema
    .optional()
    .describe(
      'Styles to set, as { property, value }: a camelCase CSS property (padding, color, fontWeight) and a kit token (--ds-space-4) or CSS value.',
    ),
};
/** An edit sets exactly one of text and styles, which becomes its change. */
export const editSchema = z
  .object(editShape)
  .strict()
  .transform(({ text, styles, ...edit }, ctx) => {
    if (text !== undefined && styles === undefined)
      return { ...edit, change: { kind: 'text' as const, value: text } };
    if (styles !== undefined && text === undefined)
      return { ...edit, change: { kind: 'style' as const, styles } };
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Set text or styles, one per edit.' });
    return z.NEVER;
  });

const ALIGN_EDGES = ['left', 'centerX', 'right', 'top', 'centerY', 'bottom'] as const;
export const arrangeShape = {
  ...scopeShape,
  mutationId: mutationIdSchema,
  frames: z
    .array(
      z
        .object({
          designId: canvasIdentifierSchema,
          expectedLayoutVersion: versionSchema.describe('The layoutVersion canvas_read listed.'),
          rect: frameRectSchema
            .optional()
            .describe('The frame’s whole new place and size; leave it out to align or distribute.'),
        })
        .strict(),
    )
    .min(1)
    .max(CANVAS_LIMITS.maxFramesPerArrange)
    .refine(
      (frames) => !hasDuplicate(frames.map((frame) => frame.designId)),
      'Name each frame once.',
    ),
  align: z
    .enum(ALIGN_EDGES)
    .optional()
    .describe('Line the frames up on this edge or centre of their bounds.'),
  distribute: z
    .enum(['horizontal', 'vertical'])
    .optional()
    .describe('Space the frames evenly between the outermost two.'),
};
export const arrangeSchema = z
  .object(arrangeShape)
  .strict()
  .superRefine((input, ctx) => {
    const issue = arrangeIssue(input);
    if (issue) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue });
  });

function arrangeIssue(input: {
  frames: { rect?: unknown }[];
  align?: string;
  distribute?: string;
}): string | null {
  const rects = input.frames.filter((frame) => frame.rect !== undefined).length;
  if (input.align && input.distribute) return 'Align or distribute, one per arrange.';
  if (!input.align && !input.distribute)
    return rects === input.frames.length ? null : 'Give each frame its rect.';
  if (rects > 0) return 'Leave rects out to align or distribute.';
  if (input.align && input.frames.length < 2) return 'Align two or more frames.';
  if (input.distribute && input.frames.length < 3) return 'Distribute three or more frames.';
  return null;
}

export const removeSchema = removeFramesInputSchema
  .extend({ ...scopeShape, mutationId: mutationIdSchema })
  .strict();

export const annotateShape = {
  ...annotateCanvasInputSchema.innerType().shape,
  ...scopeShape,
  mutationId: mutationIdSchema,
};
export const annotateSchema = z.object(annotateShape).strict();

export const exportSchema = z
  .object({
    ...scopeShape,
    designId: canvasIdentifierSchema,
    to: projectPathSchema.describe('The file to write, relative to the project folder.'),
    format: z
      .enum(['png', 'svg'])
      .default('png')
      .describe('svg only for a frame whose root element is a single <svg>.'),
    scale: z
      .union([z.literal(1), z.literal(2), z.literal(3)])
      .default(1)
      .describe('PNG pixels per CSS pixel; 1 is the frame’s own size.'),
    overwrite: z.boolean().default(false).describe('Replace a file already at that path.'),
  })
  .strict();

export const importImageSchema = z
  .object({
    ...scopeShape,
    from: projectPathSchema.describe('The image to import, relative to the project folder.'),
  })
  .strict();

/** The catalog entries one design_system_read catalog read names. */
const entryNamesSchema = z.array(catalogNameSchema).min(1).max(16);
export const designSystemReadShape = {
  ...scopeShape,
  view: z
    .enum(['list', 'kit', 'catalog'])
    .describe('list: every design system. kit: one whole kit. catalog: its ready-made components.'),
  ref: designSystemRefSchema
    .optional()
    .describe('The kit to read; required for kit, the turn’s kit for catalog when left out.'),
  entries: entryNamesSchema
    .optional()
    .describe('For catalog: the components to read by name; all of them when left out.'),
  offset: pageSchema.optional().describe('For list: the first design system to list.'),
  limit: z.number().int().min(1).max(32).optional(),
};
export const designSystemReadSchema = z.discriminatedUnion('view', [
  z
    .object({
      ...scopeShape,
      view: z.literal('list'),
      offset: pageSchema.default(0),
      limit: z.number().int().min(1).max(32).default(32),
    })
    .strict(),
  z.object({ ...scopeShape, view: z.literal('kit'), ref: designSystemRefSchema }).strict(),
  z
    .object({
      ...scopeShape,
      view: z.literal('catalog'),
      ref: designSystemRefSchema.optional(),
      entries: entryNamesSchema.optional(),
    })
    .strict(),
]);

export const designSystemSaveShape = {
  ...scopeShape,
  mutationId: mutationIdSchema,
  ...kitSaveShape,
};
export const designSystemSaveSchema = z.object(designSystemSaveShape).strict();

export const designSystemApplySchema = z
  .object({
    ...scopeShape,
    mutationId: mutationIdSchema,
    designId: canvasIdentifierSchema,
    expectedRevisionId: canvasIdentifierSchema.describe('The frame’s current revisionId.'),
    ref: designSystemRefSchema.describe('The design system version and mode to apply.'),
  })
  .strict();

export const designSystemCheckSchema = z
  .object({
    ...scopeShape,
    paths: z
      .array(projectPathSchema)
      .min(1)
      .max(16)
      .default(['src'])
      .describe(
        'The files and folders to check, relative to the project folder; src when left out.',
      ),
  })
  .strict();
