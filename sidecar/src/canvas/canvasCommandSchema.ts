// The validated shape of every `canvas.*` request the pane may send. The
// renderer mirror in protocol.ts must describe exactly what this accepts.

import { z } from 'zod';
import { annotateCanvasInputSchema } from './canvasAnnotationSchema.js';
import { documentIdSchema } from './designSystemDocument.js';
import { DESIGN_SYSTEM_LIMITS, designSystemObjectSchema } from './designSystems.js';
import { MAX_CAPTURE_BASE64_LENGTH, MAX_CAPTURE_SVG_BYTES } from './canvasCaptures.js';
import { MAX_COVER_BASE64_LENGTH } from './canvasCovers.js';
import { MAX_THUMBNAIL_BASE64_LENGTH } from './canvasLibrary.js';
import { MAX_KIT_CAPTURE_BASE64_LENGTH } from './kitCaptures.js';
import { catalogNameSchema, propPicksSchema } from './kitCatalog.js';
import {
  arrangeFramesInputSchema,
  removeFramesInputSchema,
  renameFrameInputSchema,
  reorderFramesInputSchema,
  setFrameHiddenInputSchema,
  undoRemovalInputSchema,
} from './frameEditSchema.js';
import { editElementInputSchema } from './elementEditSchema.js';
import type { CanvasCommand } from '@droidex/protocol';
import {
  CANVAS_LIMITS,
  canvasIdentifierSchema,
  canvasNameSchema,
  createFramesInputSchema,
  designSystemRefSchema,
  designSystemVersionRefSchema,
  designSystemAdherenceSchema,
  switchRevisionInputSchema,
  revisionPageSchema,
  revisionRefSchema,
  writeFilesInputSchema,
} from './schema.js';

// A requestId correlates one reply and nothing else, so it shares the canvas
// identifier rule and the renderer validator can hold the same bound. An
// appSessionId never reaches a filesystem path, so it is bounded, not
// charset-checked.
const request = { requestId: canvasIdentifierSchema };
const session = { appSessionId: z.string().min(1).max(200) };
const target = { ...session, canvasId: canvasIdentifierSchema };
/** A measured length in CSS pixels, or a count of elements, from a design's preview. */
const layoutCount = z.number().int().nonnegative().max(1_000_000);
const base64Schema = (maxLength: number) =>
  z
    .string()
    .max(maxLength)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/);
const kitName = {
  name: z.string().trim().min(1).max(DESIGN_SYSTEM_LIMITS.maxNameLength),
};
const kitVersionSchema = z.number().int().positive().safe();
const kitDocument = designSystemObjectSchema.shape;
const kitCaptureItemSchema = z.union([
  documentIdSchema,
  z.object({ entry: catalogNameSchema }).strict(),
]);
const designSystemProposalRefSchema = z
  .object({
    id: canvasIdentifierSchema,
    proposalId: canvasIdentifierSchema,
    mode: designSystemRefSchema.shape.mode,
  })
  .strict();
// A DESIGN.md becomes kit guidance, so it shares the guidance bound; pasted
// CSS or a config is only read for tokens.
const MAX_PASTED_TOKEN_SOURCE_BYTES = 64 * 1024;
const designSystemSourceSchema = z
  .object({ kind: z.enum(['designMd', 'cssOrTailwind']), text: z.string() })
  .strict()
  .refine(
    ({ kind, text }) =>
      Buffer.byteLength(text) <=
      (kind === 'designMd' ? DESIGN_SYSTEM_LIMITS.maxGuidanceBytes : MAX_PASTED_TOKEN_SOURCE_BYTES),
    { message: 'That source is too large for a design system. Shorten it and try again.' },
  );

export const canvasCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('canvas.list'), ...request }).strict(),
  z
    .object({ type: z.literal('canvas.listAssets'), ...request, canvasId: canvasIdentifierSchema })
    .strict(),
  z.object({ type: z.literal('canvas.attachment'), ...request, ...session }).strict(),
  z
    .object({
      type: z.literal('canvas.listRevisions'),
      ...request,
      canvasId: canvasIdentifierSchema,
      designId: canvasIdentifierSchema,
      page: revisionPageSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.diffRevisions'),
      ...request,
      canvasId: canvasIdentifierSchema,
      designId: canvasIdentifierSchema,
      from: canvasIdentifierSchema,
      to: canvasIdentifierSchema,
    })
    .strict(),
  z
    .object({ type: z.literal('canvas.subscribe'), ...request, canvasId: canvasIdentifierSchema })
    .strict(),
  z
    .object({ type: z.literal('canvas.unsubscribe'), ...request, canvasId: canvasIdentifierSchema })
    .strict(),
  z
    .object({
      type: z.literal('canvas.readArtifact'),
      ...request,
      canvasId: canvasIdentifierSchema,
      designId: canvasIdentifierSchema,
      revisionId: canvasIdentifierSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.reportPreview'),
      ...request,
      canvasId: canvasIdentifierSchema,
      report: z
        .object({
          designId: canvasIdentifierSchema,
          revisionId: canvasIdentifierSchema,
          outcome: z.enum(['loading', 'rendered', 'failed']),
          // The preview's own caps: eight diagnostics of at most 512 bytes each.
          errors: z.array(z.string().max(512)).max(8),
          layout: z
            .object({
              viewportWidth: layoutCount,
              viewportHeight: layoutCount,
              contentLeft: layoutCount,
              contentWidth: layoutCount,
              contentHeight: layoutCount,
              overflowX: layoutCount,
              overflowY: layoutCount,
              clippedBottom: layoutCount,
              clippedText: layoutCount,
            })
            .strict()
            .optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.readSource'),
      ...request,
      canvasId: canvasIdentifierSchema,
      designId: canvasIdentifierSchema,
      revisionId: canvasIdentifierSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.createCanvas'),
      ...request,
      ...session,
      mutationId: canvasIdentifierSchema,
      name: canvasNameSchema.optional(),
    })
    .strict(),
  z.object({ type: z.literal('canvas.attach'), ...request, ...target }).strict(),
  z.object({ type: z.literal('canvas.detach'), ...request, ...session }).strict(),
  z
    .object({
      type: z.literal('canvas.setDesignSystemAdherence'),
      ...request,
      ...target,
      designSystemAdherence: designSystemAdherenceSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.create'),
      ...request,
      ...target,
      input: createFramesInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.write'),
      ...request,
      ...target,
      input: writeFilesInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.editElement'),
      ...request,
      ...target,
      input: editElementInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.switchRevision'),
      ...request,
      ...target,
      input: switchRevisionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.arrange'),
      ...request,
      ...target,
      input: arrangeFramesInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.remove'),
      ...request,
      ...target,
      input: removeFramesInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.undoRemoval'),
      ...request,
      ...target,
      input: undoRemovalInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.renameFrame'),
      ...request,
      ...target,
      input: renameFrameInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.setFrameHidden'),
      ...request,
      ...target,
      input: setFrameHiddenInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.reorderFrames'),
      ...request,
      ...target,
      input: reorderFramesInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.annotate'),
      ...request,
      ...target,
      input: annotateCanvasInputSchema,
    })
    .strict(),
  z.object({ type: z.literal('canvas.listDesignSystems'), ...request }).strict(),
  z
    .object({
      type: z.literal('canvas.readDesignSystem'),
      ...request,
      ref: designSystemVersionRefSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.readDesignSystemVersionContent'),
      ...request,
      ref: designSystemVersionRefSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.readEditTokens'),
      ...request,
      ref: designSystemVersionRefSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.saveDesignSystem'),
      ...request,
      mutationId: canvasIdentifierSchema,
      id: canvasIdentifierSchema,
      baseVersion: kitVersionSchema,
      ...kitName,
      cover: kitDocument.cover,
      sections: kitDocument.sections,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.listDesignSystemVersions'),
      ...request,
      id: canvasIdentifierSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.restoreDesignSystemVersion'),
      ...request,
      mutationId: canvasIdentifierSchema,
      id: canvasIdentifierSchema,
      version: kitVersionSchema,
      onto: kitVersionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.setDesignSystemDeleted'),
      ...request,
      mutationId: canvasIdentifierSchema,
      id: canvasIdentifierSchema,
      deleted: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.acceptDesignSystemProposal'),
      ...request,
      mutationId: canvasIdentifierSchema,
      id: canvasIdentifierSchema,
      proposalId: canvasIdentifierSchema,
      onto: kitVersionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.discardDesignSystemProposal'),
      ...request,
      id: canvasIdentifierSchema,
      proposalId: canvasIdentifierSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.copyDesignSystem'),
      ...request,
      mutationId: canvasIdentifierSchema,
      source: designSystemVersionRefSchema,
      ...kitName,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.importDesignSystem'),
      ...request,
      mutationId: canvasIdentifierSchema,
      ...kitName,
      source: designSystemSourceSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.readKitPreview'),
      ...request,
      target: z.discriminatedUnion('kind', [
        z
          .object({
            kind: z.literal('preview'),
            ref: z.union([designSystemRefSchema, designSystemProposalRefSchema]),
            item: documentIdSchema,
          })
          .strict(),
        z
          .object({
            kind: z.literal('catalog'),
            ref: designSystemRefSchema,
            entry: catalogNameSchema,
            props: propPicksSchema,
          })
          .strict(),
      ]),
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.saveKitCapture'),
      ...request,
      ref: designSystemRefSchema,
      item: kitCaptureItemSchema,
      png: base64Schema(MAX_KIT_CAPTURE_BASE64_LENGTH),
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.readKitCapture'),
      ...request,
      ref: designSystemRefSchema,
      item: kitCaptureItemSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.readKitFonts'),
      ...request,
      ref: designSystemVersionRefSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.saveLibraryItem'),
      ...request,
      mutationId: canvasIdentifierSchema,
      canvasId: canvasIdentifierSchema,
      revision: revisionRefSchema,
      name: canvasNameSchema,
      thumbnail: base64Schema(MAX_THUMBNAIL_BASE64_LENGTH).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.listLibraryItems'),
      ...request,
      query: z.string().max(CANVAS_LIMITS.maxFrameNameLength),
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.readLibraryThumbnail'),
      ...request,
      itemId: canvasIdentifierSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.saveCover'),
      ...request,
      canvasId: canvasIdentifierSchema,
      png: base64Schema(MAX_COVER_BASE64_LENGTH),
    })
    .strict(),
  z
    .object({ type: z.literal('canvas.readCover'), ...request, canvasId: canvasIdentifierSchema })
    .strict(),
  z
    .object({
      type: z.literal('canvas.removalPreview'),
      ...request,
      canvasId: canvasIdentifierSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.removeCanvas'),
      ...request,
      canvasId: canvasIdentifierSchema,
      expectedSequence: z.number().int().nonnegative(),
      expectedAttachedAppSessionIds: z.array(session.appSessionId),
    })
    .strict(),
  z
    .object({
      type: z.literal('canvas.reportCapture'),
      ...request,
      captureId: canvasIdentifierSchema,
      capture: z.union([
        z
          .object({
            ok: z.literal(true),
            png: base64Schema(MAX_CAPTURE_BASE64_LENGTH),
          })
          .strict(),
        z
          .object({
            ok: z.literal(true),
            svg: z
              .string()
              .max(MAX_CAPTURE_SVG_BYTES)
              .refine((svg) => Buffer.byteLength(svg) <= MAX_CAPTURE_SVG_BYTES),
          })
          .strict(),
        z.object({ ok: z.literal(false), message: z.string().min(1).max(300) }).strict(),
      ]),
    })
    .strict(),
]);

/** The commands that run under a request-scoped user lease. */
export type CanvasMutation = Extract<
  CanvasCommand,
  {
    type: `canvas.${
      | 'create'
      | 'write'
      | 'editElement'
      | 'switchRevision'
      | 'arrange'
      | 'remove'
      | 'undoRemoval'
      | 'renameFrame'
      | 'setFrameHidden'
      | 'reorderFrames'
      | 'annotate'}`;
  }
>;
