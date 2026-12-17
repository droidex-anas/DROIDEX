import type { z } from 'zod/v3';
import type { TOKEN_KINDS } from './constants.js';
import type {
  documentAssetSchema,
  documentNoteSchema,
  documentPreviewSchema,
  documentSectionSchema,
  documentTokenSchema,
  tokenGroupSchema,
} from './wire/canvasDocument.js';

export type TokenKind = (typeof TOKEN_KINDS)[number];

/** Markdown the agent reads as one of the kit's rules, labelled like a file. */
export type DocumentNote = z.infer<typeof documentNoteSchema>;

/** One value for both modes, or a value for each. */
export type DocumentToken = z.infer<typeof documentTokenSchema>;
export type TokenGroup = z.infer<typeof tokenGroupSchema>;

/** An example file rendered with the kit at this size in CSS pixels. */
export type DocumentPreview = z.infer<typeof documentPreviewSchema>;
export type DocumentAsset = z.infer<typeof documentAssetSchema>;

/** One section of the document; the order of the array is the reading order. */
export type DocumentSection = z.infer<typeof documentSectionSchema>;
