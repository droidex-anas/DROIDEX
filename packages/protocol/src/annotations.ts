import type { z } from 'zod/v3';
import type { annotateCanvasInputSchema } from './wire/canvasInputs.js';
import type {
  annotationAuthorSchema,
  annotationChangeSchema,
  annotationColorSchema,
  annotationDraftSchema,
  annotationPointSchema,
  annotationRectSchema,
  annotationSchema,
} from './wire/canvasCore.js';

/** Token names the board resolves against its theme; a raw colour never crosses the wire. */
export type AnnotationColor = z.infer<typeof annotationColorSchema>;

/** Board coordinates; an annotation may be far larger than any frame. */
export type AnnotationRect = z.infer<typeof annotationRectSchema>;
export type AnnotationPoint = z.infer<typeof annotationPointSchema>;

/** The chat whose agent drew it; only that chat's agent may change it again. */
export type AnnotationAuthor = z.infer<typeof annotationAuthorSchema>;

/** What the board draws, in board coordinates. The sidecar stamps who made it and when. */
export type AnnotationDraft = z.infer<typeof annotationDraftSchema>;

export interface AnnotationStamp {
  author: AnnotationAuthor;
  createdAt: number;
  updatedAt: number;
}

export type Annotation = z.infer<typeof annotationSchema>;
export type AnnotateCanvasInput = z.infer<typeof annotateCanvasInputSchema>;

/** One commit's effect on the annotation layer, carried by the change it belongs to. */
export type AnnotationChange = z.infer<typeof annotationChangeSchema>;
