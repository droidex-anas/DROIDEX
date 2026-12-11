import type { z } from 'zod/v3';
import type { designSystemRefSchema, designSystemVersionRefSchema } from './wire/canvasCore.js';
import type {
  catalogListingSchema,
  catalogPropSchema,
  coverSchema,
  designSystemProvenanceSchema,
  kitDocumentSchema,
  kitProposalSchema,
  kitSummarySchema,
  kitVersionContentSchema,
  kitVersionEntrySchema,
  libraryProvenanceSchema,
  librarySkipSchema,
  propPicksSchema,
  savedBySchema,
} from './wire/canvasDocument.js';
import type {
  canvasRemovalPreviewSchema,
  editTokenSchema,
  libraryItemSchema,
} from './wire/canvas.js';

export type DesignSystemRef = z.infer<typeof designSystemRefSchema>;

/** One immutable kit version, without the mode a design previews it in. */
export type DesignSystemVersionRef = z.infer<typeof designSystemVersionRefSchema>;

/** The proposal a kit has waiting, in one mode; a new proposal gets a new `proposalId`. */
export interface DesignSystemProposalRef {
  id: string;
  proposalId: string;
  mode: DesignSystemRef['mode'];
}

/**
 * What a kit preview shows: a preview by its id or `cover`, from a saved
 * version or a waiting proposal, or a catalog entry by its name with the
 * options picked for its props, which a saved version alone answers for.
 */
export type KitPreviewTarget =
  | { kind: 'preview'; ref: DesignSystemRef | DesignSystemProposalRef; item: string }
  | { kind: 'catalog'; ref: DesignSystemRef; entry: string; props: PropPick[] };

/** What a kit capture shows: a preview by its id or `cover`, or a catalog entry at its defaults. */
export type KitCaptureItem = string | { entry: string };

/** A row of the design-system list: Auto, the presets, then each user kit's latest version. */
export type DesignSystemSummary = z.infer<typeof kitSummarySchema>;

/** A kit's visual: a preview of one of its examples, or an image the user chose. */
export type DesignSystemCover = z.infer<typeof coverSchema>;
export type SavedBy = z.infer<typeof savedBySchema>;

/** One saved version as the version history lists it. */
export type DesignSystemVersionEntry = z.infer<typeof kitVersionEntrySchema>;
export type DesignSystemProvenance = z.infer<typeof designSystemProvenanceSchema>;

/** A kit read from a component library in the project, and the project names it kept. */
export type LibraryProvenance = z.infer<typeof libraryProvenanceSchema>;
export type LibrarySkip = z.infer<typeof librarySkipSchema>;
export type LibrarySkipReason = LibrarySkip['reason'];

/** What deleting a canvas would end, which the renderer discloses before the user confirms. */
export type CanvasRemovalPreview = z.infer<typeof canvasRemovalPreviewSchema>;

/** A frame saved to the local library; its source canvas and revision are provenance only. */
export type LibraryItem = z.infer<typeof libraryItemSchema>;

/** One kit token a direct style edit may name, with its value in each mode. */
export type EditToken = z.infer<typeof editTokenSchema>;

/** One entry of a kit's catalog, as the kit document lists it. */
export type CatalogListing = z.infer<typeof catalogListingSchema>;

/** An attribute of an entry's element and the options it can take, `default` the one it writes. */
export type CatalogProp = z.infer<typeof catalogPropSchema>;

/** One of a catalog entry's props, and the option picked for it. */
export type PropPick = z.infer<typeof propPicksSchema>[number];

/** Immutable authored content used to compare saved kit versions. */
export type DesignSystemVersionContent = z.infer<typeof kitVersionContentSchema>;

/** A kit version as its document shows it: everything but its source. */
export type DesignSystemDocumentView = z.infer<typeof kitDocumentSchema>;

/** A kit's pending agent proposal: the version it was made on and the document it proposes. */
export type DesignSystemProposal = z.infer<typeof kitProposalSchema>;

/** A new kit's source from the dialog's New menu. */
export interface DesignSystemSource {
  kind: 'designMd' | 'cssOrTailwind';
  text: string;
}
