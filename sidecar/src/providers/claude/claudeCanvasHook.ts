import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { CANVAS_MCP_SERVER_NAME } from '../../canvas/canvasMcpNames.js';
import { EXPIRED_TURN } from '../../canvas/canvasError.js';

/**
 * Pins every Canvas call to the turn lease that was live when the model made
 * it, so a call that runs late cannot act under a later turn. Each Claude
 * process keeps its own tool-use binding until that process closes.
 */
export function claudeCanvasHook(
  activeScope: () => string | undefined,
): NonNullable<NonNullable<Options['hooks']>['PreToolUse']>[number] {
  const pinned = new Map<string, string>();
  return {
    matcher: `mcp__${CANVAS_MCP_SERVER_NAME}__.*`,
    hooks: [
      (input) => {
        if (input.hook_event_name !== 'PreToolUse') return Promise.resolve({});
        const provided =
          typeof input.tool_input === 'object' && input.tool_input !== null
            ? (input.tool_input as Record<string, unknown>)
            : {};
        const prior = pinned.get(input.tool_use_id);
        const requested = typeof provided.scopeId === 'string' ? provided.scopeId : undefined;
        const scopeId = prior ?? requested ?? activeScope();
        if (!scopeId || (prior && requested && prior !== requested))
          return Promise.resolve({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: `scope_expired: ${EXPIRED_TURN}`,
            },
          });
        pinned.set(input.tool_use_id, scopeId);
        // Auto hands the call to the CLI's classifier, which may refuse it
        // before canUseTool is asked. Asking routes it to DROIDEX's own rule,
        // which allows every Canvas tool but canvas_remove without a card.
        const ask = input.permission_mode === 'auto';
        return Promise.resolve({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            ...(ask ? { permissionDecision: 'ask' as const } : {}),
            updatedInput: { ...provided, scopeId },
          },
        });
      },
    ],
  };
}
