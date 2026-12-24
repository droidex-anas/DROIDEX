import { VISUALS_GUIDANCE } from '../sessionGuidance.js';

/** What a harness without a system prompt is told once, beside its first request. */
export const VISUALS_NOTE = {
  type: 'text',
  text: VISUALS_GUIDANCE,
  annotations: { audience: ['assistant'] },
};
