import type { z } from 'zod/v3';
import type {
  canvasBuildStateSchema,
  canvasDiagnosticSchema,
  designSystemAdherenceSchema,
  outlineNodeSchema,
  sourceElementSchema,
  sourceOutlineSchema,
} from './wire/canvasCore.js';
import type {
  canvasSeedSchema,
  canvasTurnContextSchema,
  designRefSchema,
  elementRefSchema,
  frameRectSchema,
  revisionRefSchema,
  sourceFilesSchema,
} from './wire/canvasInputs.js';
import type {
  canvasChangeSchema,
  canvasFrameSchema,
  canvasSnapshotSchema,
  canvasSummarySchema,
  changedFrameSchema,
  createFramesResultSchema,
  frameBuildSchema,
  kitFontFaceSchema,
  kitPreviewSchema,
  ownedAssetSchema,
  previewArtifactSchema,
  writeReceiptSchema,
} from './wire/canvas.js';

/** How a canvas holds its designs to their pinned kit; `guide` is the default. */
export type DesignSystemAdherence = z.infer<typeof designSystemAdherenceSchema>;

export interface CreateCanvasResult {
  /** The canvas this mutation originally created, unchanged by a replay. */
  canvasId: string;
  /** The chat's attachment when this request settled; only this updates its cache. */
  attachedCanvasId: string | null;
}

/** A canvas an earlier DROIDEX saved in an older format; it is not opened. */
export interface OutdatedCanvas {
  canvasId: string;
  name: string;
}

/** The canvas a chat works on, or null while it is unattached (spec §6). */
export interface CanvasAttachment {
  canvasId: string | null;
  /** A canvas an earlier DROIDEX made for this chat, which cannot be opened. */
  outdated?: OutdatedCanvas;
}

export type DesignRef = z.infer<typeof designRefSchema>;
export type RevisionRef = z.infer<typeof revisionRefSchema>;
export type CanvasSeed = z.infer<typeof canvasSeedSchema>;
export type ElementRef = z.infer<typeof elementRefSchema>;
export type CanvasTurnContext = z.infer<typeof canvasTurnContextSchema>;
export type PreviewArtifact = z.infer<typeof previewArtifactSchema>;

/** What a kit preview tile loads, or the diagnostics it shows instead. */
export type KitPreview = z.infer<typeof kitPreviewSchema>;

/** One `@font-face` a kit declares, its descriptors as written and its WOFF2 file as base64. */
export type KitFontFace = z.infer<typeof kitFontFaceSchema>;

/**
 * What one mounted preview of a revision did, as the pane running it saw it.
 * The compiler cannot see a design that throws while rendering; this can.
 */
export interface PreviewReport {
  designId: string;
  revisionId: string;
  outcome: 'loading' | 'rendered' | 'failed';
  errors: string[];
  /** How the rendered design sits in its frame, once it has painted. */
  layout?: PreviewLayout;
}

/**
 * The rendered design measured against its frame, in CSS pixels: the frame's
 * size, where its boxes start from the left and how far they reach, how far
 * the page scrolls past each edge, and how many boxes cut their own text off.
 */
export interface PreviewLayout {
  viewportWidth: number;
  viewportHeight: number;
  contentLeft: number;
  contentWidth: number;
  contentHeight: number;
  overflowX: number;
  overflowY: number;
  /** Pixels of content cut off below the page's bottom edge, which no scroll reaches. */
  clippedBottom: number;
  clippedText: number;
}

export type OwnedAsset = z.infer<typeof ownedAssetSchema>;
export type FrameRect = z.infer<typeof frameRectSchema>;
export type SourceFiles = z.infer<typeof sourceFilesSchema>;
export type CanvasDiagnostic = z.infer<typeof canvasDiagnosticSchema>;
export type SourceElement = z.infer<typeof sourceElementSchema>;

/** One row of a design's source outline: something written in its source, nested as written. */
export type OutlineNode = z.infer<typeof outlineNodeSchema>;

/** What a design's root renders, in reading order, and whether it stopped at a cap. */
export type SourceOutline = z.infer<typeof sourceOutlineSchema>;

/** One design's build state and the attempt it belongs to. */
export type CanvasBuildState = z.infer<typeof canvasBuildStateSchema>;

/** What one design's build is doing, on its own. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type CanvasBuildOutcome = DistributiveOmit<CanvasBuildState, 'generation'>;

export type CanvasFrame = z.infer<typeof canvasFrameSchema>;

// `sequence` orders renderer projections; it is not the source CAS token.
export type CanvasSnapshot = z.infer<typeof canvasSnapshotSchema>;

/** A frame as a change reports it: its build travels apart, and only when it changed. */
export type ChangedFrame = z.infer<typeof changedFrameSchema>;
export type FrameBuild = z.infer<typeof frameBuildSchema>;
export type CanvasChange = z.infer<typeof canvasChangeSchema>;
export type CanvasSummary = z.infer<typeof canvasSummarySchema>;
export type CreateFramesResult = z.infer<typeof createFramesResultSchema>;
export type WriteReceipt = z.infer<typeof writeReceiptSchema>;

/** Why a frame seeded from an SVG draws it as an `<img>` instead of inline JSX. */
export type SvgImageReason = 'too_large' | 'stylesheet';
