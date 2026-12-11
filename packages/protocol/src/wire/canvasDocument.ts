import { z } from 'zod/v3';
import {
  CATALOG_LIMITS,
  DETAILED_SKIP_REASONS,
  DOCUMENT_LIMITS,
  hasDuplicate,
  HOST_PATH,
  KEPT_SKIP_REASONS,
  LIBRARY_SKIP_REASONS,
  MAX_KIT_NAME_LENGTH,
  MAX_LIBRARY_EXPORTS,
  MAX_LIBRARY_SKIPS,
  MAX_PROJECT_FILES,
  MAX_PROJECT_PATH_LENGTH,
  TOKEN_KINDS,
} from '../constants.js';
import {
  appSessionIdSchema,
  assetIdSchema,
  boundedStr,
  nonNegInt,
  textOfAtMost,
  timestampSchema,
  wireId,
} from './primitives.js';
import {
  canvasIdentifierSchema,
  designSystemVersionRefSchema,
  sourcePathSchema,
} from './canvasCore.js';

const TOKEN_NAME_MESSAGE =
  'A design token is a CSS custom property such as --ds-accent: lowercase words separated by hyphens.';
const TOKEN_VALUE_MESSAGE =
  'A design token value is a single CSS value without a semicolon, brace or comment.';
const ID_MESSAGE = 'A section or item id is 1 to 48 lowercase letters, digits or hyphens.';
const LABEL_MESSAGE =
  'A note label is a lowercase file name ending in .md, such as 1-rules.md, of at most 48 characters.';

export const tokenNameSchema = z.string().regex(/^--[a-z0-9]+(-[a-z0-9]+)*$/, TOKEN_NAME_MESSAGE);

export const tokenValueSchema = z
  .string()
  .trim()
  .min(1, TOKEN_VALUE_MESSAGE)
  .max(DOCUMENT_LIMITS.maxTokenValueLength, TOKEN_VALUE_MESSAGE)
  .refine((value) => !/[;{}<>]|\/\*/.test(value) && !/[\n\r\t]/.test(value), {
    message: TOKEN_VALUE_MESSAGE,
  });

export const documentIdSchema = z.string().regex(/^[a-z0-9-]{1,48}$/, ID_MESSAGE);
const titleSchema = z.string().trim().min(1).max(DOCUMENT_LIMITS.maxTitleLength);
const tokenNoteSchema = textOfAtMost(
  DOCUMENT_LIMITS.maxTokenNoteBytes,
  `A usage note is at most ${String(DOCUMENT_LIMITS.maxTokenNoteBytes)} bytes. Shorten it.`,
).optional();
const itemNoteSchema = textOfAtMost(
  DOCUMENT_LIMITS.maxItemNoteBytes,
  `A preview or asset note is at most ${String(DOCUMENT_LIMITS.maxItemNoteBytes)} bytes. Shorten it.`,
).optional();

export const documentNoteSchema = z
  .object({
    kind: z.literal('note'),
    id: documentIdSchema,
    label: z
      .string()
      .max(48, LABEL_MESSAGE)
      .regex(/^[a-z0-9][a-z0-9-]*\.md$/, LABEL_MESSAGE),
    body: textOfAtMost(
      DOCUMENT_LIMITS.maxNoteBytes,
      `A note is at most ${String(DOCUMENT_LIMITS.maxNoteBytes)} bytes. Shorten it.`,
    ),
    author: z.enum(['user', 'agent']),
  })
  .strict();

export const documentTokenSchema = z.union([
  z.object({ name: tokenNameSchema, note: tokenNoteSchema, value: tokenValueSchema }).strict(),
  z
    .object({
      name: tokenNameSchema,
      note: tokenNoteSchema,
      light: tokenValueSchema,
      dark: tokenValueSchema,
    })
    .strict(),
]);

export const tokenGroupSchema = z
  .object({
    kind: z.literal('group'),
    id: documentIdSchema,
    title: titleSchema,
    tokens: z.array(documentTokenSchema).max(DOCUMENT_LIMITS.maxTokens),
  })
  .strict();

const { previewWidthPx, previewHeightPx } = DOCUMENT_LIMITS;
export const documentPreviewSchema = z
  .object({
    kind: z.literal('preview'),
    id: documentIdSchema,
    title: titleSchema,
    example: sourcePathSchema,
    width: z.number().int().min(previewWidthPx.min).max(previewWidthPx.max),
    height: z.number().int().min(previewHeightPx.min).max(previewHeightPx.max),
    note: itemNoteSchema,
  })
  .strict();

export const documentAssetSchema = z
  .object({
    kind: z.literal('asset'),
    id: documentIdSchema,
    name: titleSchema,
    assetId: assetIdSchema,
    note: itemNoteSchema,
  })
  .strict();

const sectionFields = { id: documentIdSchema, title: titleSchema };
const sectionItems = <Item extends z.ZodTypeAny>(item: Item) =>
  z.array(item).max(DOCUMENT_LIMITS.maxItemsPerSection);
const noteOrPreview = z.discriminatedUnion('kind', [documentNoteSchema, documentPreviewSchema]);

export const documentSectionSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('notes'), ...sectionFields, items: sectionItems(noteOrPreview) })
    .strict(),
  z
    .object({
      kind: z.enum(TOKEN_KINDS),
      ...sectionFields,
      items: sectionItems(z.discriminatedUnion('kind', [documentNoteSchema, tokenGroupSchema])),
    })
    .strict(),
  z
    .object({ kind: z.literal('components'), ...sectionFields, items: sectionItems(noteOrPreview) })
    .strict(),
  z
    .object({
      kind: z.literal('assets'),
      ...sectionFields,
      items: sectionItems(z.discriminatedUnion('kind', [documentNoteSchema, documentAssetSchema])),
    })
    .strict(),
]);

type ParsedDocumentSection = z.infer<typeof documentSectionSchema>;
type ParsedDocumentItem = ParsedDocumentSection['items'][number];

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

function claimOr(seen: Set<string>, key: string, message: string): string | null {
  return claim(seen, key) ? null : message;
}

function duplicateId(id: string): string {
  return `The id ${id} is used twice. Give each section and item its own id.`;
}

function itemProblem(item: ParsedDocumentItem, sets: DocumentSets): string | null {
  if (!claim(sets.ids, item.id)) return duplicateId(item.id);
  if (item.kind === 'note') {
    return claimOr(sets.labels, item.label, `Two notes are called ${item.label}. Rename one.`);
  }
  if (item.kind === 'group') {
    const repeated = item.tokens.find((token) => !claim(sets.tokenNames, token.name));
    return repeated ? `${repeated.name} is declared twice. Keep one.` : null;
  }
  if (item.kind === 'preview') {
    return item.id === 'cover'
      ? 'A preview cannot use the id cover. Choose another.'
      : claimOr(
          sets.previewTitles,
          item.title,
          `Two previews are called ${item.title}. Rename one.`,
        );
  }
  return claimOr(sets.assetNames, item.name, `Two images are called ${item.name}. Rename one.`);
}

function documentProblem(sections: ParsedDocumentSection[]): string | null {
  const kinds = new Set<string>();
  const sets: DocumentSets = {
    ids: new Set(),
    labels: new Set(),
    tokenNames: new Set(),
    previewTitles: new Set(),
    assetNames: new Set(),
  };
  for (const section of sections) {
    if (section.kind !== 'notes' && !claim(kinds, section.kind))
      return `A design system has one ${section.kind} section. Move "${section.title}" into it.`;
    if (!claim(sets.ids, section.id)) return duplicateId(section.id);
    for (const item of section.items) {
      const problem = itemProblem(item, sets);
      if (problem !== null) return problem;
    }
  }
  if (sets.tokenNames.size > DOCUMENT_LIMITS.maxTokens)
    return `A design system declares at most ${String(DOCUMENT_LIMITS.maxTokens)} tokens.`;
  if (sets.previewTitles.size > DOCUMENT_LIMITS.maxPreviews)
    return `A design system has at most ${String(DOCUMENT_LIMITS.maxPreviews)} previews.`;
  if (sets.assetNames.size > DOCUMENT_LIMITS.maxAssets)
    return `A design system has at most ${String(DOCUMENT_LIMITS.maxAssets)} images.`;
  return null;
}

export const documentSectionsSchema = z
  .array(documentSectionSchema)
  .max(
    DOCUMENT_LIMITS.maxSections,
    `A design system has at most ${String(DOCUMENT_LIMITS.maxSections)} sections.`,
  )
  .superRefine((sections, context) => {
    const problem = documentProblem(sections);
    if (problem !== null) context.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  });

const exportNameSchema = z
  .string()
  .max(128)
  .regex(/^[A-Za-z$][\w$]*$/);
const projectPathSchema = boundedStr(MAX_PROJECT_PATH_LENGTH);
const reviewTextSchema = projectPathSchema.refine(
  (text) => !HOST_PATH.test(text),
  'A library review names no absolute path.',
);

export const librarySkipSchema = z
  .object({
    file: reviewTextSchema,
    reason: z.enum(LIBRARY_SKIP_REASONS),
    detail: reviewTextSchema.nullable(),
  })
  .strict()
  .refine(
    (skip) => (skip.detail !== null) === DETAILED_SKIP_REASONS.has(skip.reason),
    'A review record has a detail exactly when its reason names one.',
  );

export const libraryProvenanceSchema = z
  .object({
    kind: z.literal('shadcn'),
    components: z
      .record(exportNameSchema, projectPathSchema)
      .refine(
        (record) => Object.keys(record).length <= MAX_LIBRARY_EXPORTS,
        'A library kit records too many exports.',
      ),
    tokens: z
      .record(tokenNameSchema, tokenNameSchema)
      .refine(
        (record) => Object.keys(record).length <= DOCUMENT_LIMITS.maxTokens,
        'A library kit records too many tokens.',
      ),
    skipped: z.array(librarySkipSchema).max(MAX_LIBRARY_SKIPS),
    skippedCount: nonNegInt,
    partialCount: nonNegInt,
  })
  .strict()
  .refine((library) => {
    const kept = library.skipped.filter(({ reason }) => KEPT_SKIP_REASONS.has(reason)).length;
    return kept <= library.partialCount && library.skipped.length - kept <= library.skippedCount;
  }, 'A library kit lists more review records than it counts.')
  .refine(
    (library) => !hasDuplicate(library.skipped.map(({ file }) => file)),
    'A library kit reviews a file more than once.',
  );

export const designSystemProvenanceSchema = z.union([
  z
    .object({
      sourceCanvasId: canvasIdentifierSchema,
      revision: z
        .object({ designId: canvasIdentifierSchema, revisionId: canvasIdentifierSchema })
        .strict(),
    })
    .strict(),
  z.object({ copiedFrom: designSystemVersionRefSchema }).strict(),
  z
    .object({
      project: z
        .object({
          name: boundedStr(255),
          files: z.array(projectPathSchema).min(1).max(MAX_PROJECT_FILES),
          library: libraryProvenanceSchema.optional(),
        })
        .strict(),
    })
    .strict(),
]);

export const importNameSchema = z
  .string()
  .regex(/^[A-Za-z_$][\w$]*$/, 'Name one export, such as Button')
  .max(CATALOG_LIMITS.maxNameLength);

export const catalogNameSchema = z.string().trim().min(1).max(CATALOG_LIMITS.maxNameLength);

const propOptionSchema = z
  .string()
  .regex(/^[A-Za-z0-9][\w-]*$/, 'Name an option with letters, digits, - and _, such as outline')
  .max(40);

export const catalogPropSchema = z
  .object({
    name: importNameSchema,
    options: z.array(propOptionSchema).min(2).max(CATALOG_LIMITS.maxOptionsPerProp),
    default: propOptionSchema,
  })
  .strict()
  .refine((prop) => !hasDuplicate(prop.options), { message: 'A prop lists each option once' })
  .refine((prop) => prop.options.includes(prop.default), {
    message: "A prop's default is one of its options",
  });

export const propPicksSchema = z
  .array(z.object({ name: importNameSchema, value: propOptionSchema }).strict())
  .max(CATALOG_LIMITS.maxPropsPerEntry)
  .refine((picks) => !hasDuplicate(picks.map((pick) => pick.name)), {
    message: 'Pick each prop once',
  });

export const catalogListingSchema = z
  .object({
    name: boundedStr(CATALOG_LIMITS.maxNameLength),
    module: sourcePathSchema.nullable(),
    note: boundedStr(CATALOG_LIMITS.maxNoteLength).nullable(),
    props: z
      .array(catalogPropSchema)
      .max(CATALOG_LIMITS.maxPropsPerEntry)
      .refine((props) => !hasDuplicate(props.map((prop) => prop.name))),
  })
  .strict();

export const swatchesSchema = z
  .object({ surface: tokenValueSchema, accent: tokenValueSchema })
  .strict();

export const coverSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('preview'), example: sourcePathSchema }).strict(),
    z.object({ kind: z.literal('image'), assetId: assetIdSchema }).strict(),
  ])
  .nullable();

export const savedBySchema = z.discriminatedUnion('actor', [
  z.object({ actor: z.literal('user') }).strict(),
  z.object({ actor: z.literal('agent'), appSessionId: appSessionIdSchema }).strict(),
]);

const kitNameSchema = boundedStr(MAX_KIT_NAME_LENGTH);
const kitKindSchema = z.enum(['auto', 'preset', 'user']);

export const kitSummarySchema = z.object({
  id: wireId,
  version: nonNegInt,
  name: kitNameSchema,
  kind: kitKindSchema,
  swatches: z.object({ light: swatchesSchema, dark: swatchesSchema }),
  cover: z.boolean(),
  savedAt: timestampSchema.nullable(),
  proposal: z.boolean(),
});

export const kitVersionContentSchema = z.object({
  name: kitNameSchema,
  cover: coverSchema,
  sections: documentSectionsSchema,
});

export const kitProposalSchema = z
  .object({
    proposalId: wireId,
    baseVersion: nonNegInt,
    proposedAt: timestampSchema,
    appSessionId: appSessionIdSchema,
    name: kitNameSchema,
    cover: coverSchema,
    sections: documentSectionsSchema,
  })
  .strict();

export const kitDocumentSchema = kitVersionContentSchema.extend({
  id: wireId,
  version: nonNegInt,
  latestVersion: nonNegInt,
  kind: kitKindSchema,
  examples: z.array(sourcePathSchema).max(64),
  catalog: z
    .array(catalogListingSchema)
    .max(CATALOG_LIMITS.maxEntries)
    .refine((entries) => !hasDuplicate(entries.map((entry) => entry.name))),
  unmapped: z.array(tokenNameSchema).max(DOCUMENT_LIMITS.maxTokens),
  provenance: designSystemProvenanceSchema.nullable(),
  savedAt: timestampSchema.nullable(),
  savedBy: savedBySchema.nullable(),
  proposal: kitProposalSchema.nullable(),
});

export const kitVersionEntrySchema = z.object({
  version: nonNegInt,
  savedAt: timestampSchema,
  savedBy: savedBySchema,
});

export function isDocumentSections(value: unknown): value is ParsedDocumentSection[] {
  return documentSectionsSchema.safeParse(value).success;
}

export function isKitDocument(value: unknown): boolean {
  return kitDocumentSchema.safeParse(value).success;
}
