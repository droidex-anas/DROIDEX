import { z } from 'zod';
import type { FigmaBox, FigmaNode } from '@droidex/protocol';

// Main reads Figma's API; this is the boundary where its reduced frame becomes
// trusted. Colours and font names are checked to the characters a Tailwind
// arbitrary value can carry, so figmaJsx writes them into classes unescaped.

// maxTotalText and maxFontLength are CANVAS_LIMITS.maxFileBytes, which schema.ts
// (this file's importer) owns: a font is written into a stylesheet of its own family.
const FIGMA_LIMITS = {
  maxNodes: 2000,
  maxDepth: 48,
  maxTextLength: 20_000,
  maxTotalText: 256 * 1024,
  // A stylesheet per family, beside main.tsx, within a design's file limit.
  maxFonts: 32,
  maxFontLength: 256 * 1024,
} as const;

const colorSchema = z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/);
const assetIdSchema = z.string().regex(/^[0-9a-f]{64}$/);
const lengthSchema = z.number().finite().min(-100_000).max(100_000);
const sizeSchema = z.number().finite().min(0).max(100_000);
const sizingSchema = z.enum(['fixed', 'hug', 'fill']);
const constraintSchema = z.enum(['start', 'end', 'center', 'stretch', 'scale']);
const familySchema = z.string().regex(/^[A-Za-z0-9 -]{1,80}$/);
const weightSchema = z.number().int().min(1).max(1000);
const UNICODE_RANGE =
  /^U\+[0-9A-Fa-f?]{1,6}(?:-[0-9A-Fa-f]{1,6})?(?:, ?U\+[0-9A-Fa-f?]{1,6}(?:-[0-9A-Fa-f]{1,6})?)*$/;

const fillSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('solid'), color: colorSchema }).strict(),
  z
    .object({
      kind: z.literal('linear'),
      angle: z.number().finite(),
      stops: z
        .array(z.object({ color: colorSchema, position: z.number().min(0).max(1) }).strict())
        .min(2)
        .max(16),
    })
    .strict(),
  z
    .object({
      kind: z.literal('image'),
      assetId: assetIdSchema,
      fit: z.enum(['cover', 'contain']),
      opacity: z.number().min(0).max(1),
    })
    .strict(),
]);

const base = {
  name: z.string().max(200),
  x: lengthSchema,
  y: lengthSchema,
  width: sizeSchema,
  height: sizeSchema,
  absolute: z.boolean(),
  sizing: z.object({ width: sizingSchema, height: sizingSchema }).strict().nullable(),
  constraints: z
    .object({ horizontal: constraintSchema, vertical: constraintSchema })
    .strict()
    .nullable(),
  opacity: z.number().min(0).max(1),
};

const textSchema = z
  .object({
    ...base,
    kind: z.literal('text'),
    characters: z.string().max(FIGMA_LIMITS.maxTextLength),
    color: colorSchema.nullable(),
    fontFamily: familySchema,
    fontWeight: weightSchema,
    fontSize: z.number().finite().positive().max(1000),
    italic: z.boolean(),
    lineHeight: z.number().finite().positive().max(2000).nullable(),
    letterSpacing: z.number().finite().min(-100).max(100),
    align: z.enum(['left', 'center', 'right', 'justify']),
    textCase: z.enum(['none', 'upper', 'lower', 'title']),
    decoration: z.enum(['none', 'underline', 'strikethrough']),
  })
  .strict();

const pictureSchema = z
  .object({ ...base, kind: z.literal('picture'), assetId: assetIdSchema })
  .strict();

const boxSchema: z.ZodType<FigmaBox> = z.lazy(() =>
  z
    .object({
      ...base,
      kind: z.literal('box'),
      layout: z
        .object({
          direction: z.enum(['row', 'column']),
          gap: lengthSchema,
          padding: z.tuple([sizeSchema, sizeSchema, sizeSchema, sizeSchema]),
          justify: z.enum(['start', 'center', 'end', 'between']),
          align: z.enum(['start', 'center', 'end', 'baseline']),
          wrap: z.boolean(),
        })
        .strict()
        .nullable(),
      fills: z.array(fillSchema).max(8),
      stroke: z
        .object({
          color: colorSchema,
          weight: z.number().finite().positive().max(1000),
          align: z.enum(['inside', 'center', 'outside']),
        })
        .strict()
        .nullable(),
      radius: z.union([
        z.literal('full'),
        z.tuple([sizeSchema, sizeSchema, sizeSchema, sizeSchema]),
      ]),
      shadows: z
        .array(
          z
            .object({
              inset: z.boolean(),
              x: lengthSchema,
              y: lengthSchema,
              blur: sizeSchema,
              spread: lengthSchema,
              color: colorSchema,
            })
            .strict(),
        )
        .max(8),
      clips: z.boolean(),
      children: z.array(nodeSchema),
    })
    .strict(),
);

const nodeSchema: z.ZodType<FigmaNode> = z.lazy(() =>
  z.union([boxSchema, textSchema, pictureSchema]),
);

/** The frame a figma seed carries, bounded in nodes and depth. */
export const figmaRootSchema = boxSchema.superRefine((root, context) => {
  let nodes = 0;
  let deepest = 0;
  let characters = 0;
  const walk = (node: FigmaNode, depth: number) => {
    nodes += 1;
    deepest = Math.max(deepest, depth);
    if (node.kind === 'text') characters += node.characters.length;
    if (node.kind === 'box') for (const child of node.children) walk(child, depth + 1);
  };
  walk(root, 1);
  if (nodes > FIGMA_LIMITS.maxNodes || deepest > FIGMA_LIMITS.maxDepth)
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: `A Figma import draws at most ${String(FIGMA_LIMITS.maxNodes)} layers, ${String(FIGMA_LIMITS.maxDepth)} deep. Import a smaller frame.`,
    });
  // Text alone past a design file's size can never fit, so it is refused before drawing.
  if (characters > FIGMA_LIMITS.maxTotalText)
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'This Figma frame has too much text to draw as one design. Import a smaller frame.',
    });
});

// Written into a stylesheet's @font-face as is: the family is quoted, and the
// range and base64 data hold no character that could end a declaration.
const fontSchema = z
  .object({
    family: familySchema,
    italic: z.boolean(),
    weight: z.tuple([weightSchema, weightSchema]),
    unicodeRange: z.string().max(4096).regex(UNICODE_RANGE),
    woff2: z
      .string()
      .max(FIGMA_LIMITS.maxFontLength)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();

export const figmaSeedSchema = z
  .object({
    kind: z.literal('figma'),
    // Written into a line comment, so it may hold no line terminator.
    link: z
      .string()
      .max(2048)
      .regex(/^https:\/\/(?:www\.)?figma\.com\/[^\s\u2028\u2029]+$/),
    root: figmaRootSchema,
    fonts: z.array(fontSchema).max(FIGMA_LIMITS.maxFonts),
  })
  .strict();
