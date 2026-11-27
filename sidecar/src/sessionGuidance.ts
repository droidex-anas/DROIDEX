import { DESIGN_SESSION_GUIDANCE } from './canvas/designSessionGuidance.js';
import { PROJECT_LEAD_INSTRUCTIONS } from './projects/projectLeadGuide.js';
import type { SessionPurpose } from '@droidex/protocol';

/** What a session's harness appends to its system prompt, when its job needs saying. */
export function sessionGuidance(
  sessionPurpose: SessionPurpose | undefined,
  leadsProject: boolean | undefined,
): string | undefined {
  if (sessionPurpose === 'design') return DESIGN_SESSION_GUIDANCE;
  return leadsProject ? PROJECT_LEAD_INSTRUCTIONS : undefined;
}
