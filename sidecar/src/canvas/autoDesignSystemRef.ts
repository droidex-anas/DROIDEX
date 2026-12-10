import type { DesignSystemRef } from '@droidex/protocol';

/**
 * What a request runs under when the user chose no kit and pinned no frame:
 * the agent takes the style from the prompt and the canvas instead.
 */
export const AUTO_DESIGN_SYSTEM_ID = 'auto';
export const AUTO_DESIGN_SYSTEM_VERSION = 1;

export const AUTO_DESIGN_SYSTEM_REF: DesignSystemRef = {
  id: AUTO_DESIGN_SYSTEM_ID,
  version: AUTO_DESIGN_SYSTEM_VERSION,
  mode: 'light',
};
