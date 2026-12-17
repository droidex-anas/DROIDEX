import type { z } from 'zod/v3';
import type { WriteReceipt } from './canvas-state.js';
import type {
  editElementInputSchema,
  layerChangeSchema,
  layerRefSchema,
  styleValueSchema,
} from './wire/canvasInputs.js';

/** One property's new value: a kit token's name (`--ds-space-2`) or a raw CSS value. */
export type StyleValue = z.infer<typeof styleValueSchema>;
export type EditElementInput = z.infer<typeof editElementInputSchema>;

/** A row of a frame's revision's outline, as a layer edit names it. */
export type LayerRef = z.infer<typeof layerRefSchema>;
export type LayerChange = z.infer<typeof layerChangeSchema>;

/** An edit's revision, and the nodeId of the row a layer edit lands on in it; null for any other edit, or a replay. */
export interface ElementEdited {
  receipt: WriteReceipt;
  landed: string | null;
}

export type ElementEdit = EditElementInput['edit'];
