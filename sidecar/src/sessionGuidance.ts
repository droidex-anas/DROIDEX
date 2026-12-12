import { DESIGN_SESSION_GUIDANCE } from './canvas/designSessionGuidance.js';
import type { DesignSystemRef, SessionPurpose } from '@droidex/protocol';

/** What a session's harness appends to its system prompt, when its job needs saying. */
export function sessionGuidance(
  sessionPurpose: SessionPurpose | undefined,
  appDesignSystem: DesignSystemRef | undefined,
): string | undefined {
  if (sessionPurpose === 'design') return DESIGN_SESSION_GUIDANCE;
  return appDesignSystem ? designSystemAppGuidance(appDesignSystem) : undefined;
}

// Not every harness reads AGENTS.md (Claude Code does not), so each is told where the rules are.
function designSystemAppGuidance({ id, version }: DesignSystemRef): string {
  return `This project builds on version ${String(version)} of the DROIDEX design system ${id}, which design-system.json names. Before you build UI, read AGENTS.md and DESIGN.md, or canvas-export/guidance.md, whichever are present. Build UI from the design system's primitives, imported from @droidex/design-system, and take every colour, type size, space, radius and shadow from its tokens, never raw values or Tailwind's default palette classes. When you change UI, call design_system_check (a droidex-canvas MCP tool) and fix what it finds before you reply.`;
}
