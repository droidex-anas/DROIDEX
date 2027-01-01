import {
  ToolConfirmationOutcome,
  type ClientAskUserHandler,
  type AskUserRequestParams,
  type ClientPermissionHandler,
  type RequestPermissionRequestParams,
  type RequestPermissionHandlerResult,
} from '@factory/droid-sdk/node';

import {
  effectivePermissionToolUses,
  mcpPermissionTargets,
  normalizeMcpServerName,
  splitNamespacedTool,
} from '../../automations/permissionPolicy.js';
import { MCP_SERVER_DESCRIPTIONS } from '../../deferredTools.js';
import { isRunOnTool } from '../../sessionsMcpPolicy.js';
import {
  classifyPermission,
  confirmationType,
  droidPermissionKind,
  permissionSignature,
} from './droidPermissions.js';
import type { Autonomy, PermissionOutcome, SessionQuestion } from '@droidex/protocol';
import { nextInteractionRequestId, type ProviderInteractions } from '../interactions.js';
import { objectValue } from '../../values.js';

type PublicDroidOutcome = Exclude<
  ToolConfirmationOutcome,
  ToolConfirmationOutcome.ProceedForSession
>;

const DROID_OUTCOMES: Record<PermissionOutcome, PublicDroidOutcome> = {
  proceed_once: ToolConfirmationOutcome.ProceedOnce,
  proceed_always: ToolConfirmationOutcome.ProceedAlways,
  proceed_auto_run: ToolConfirmationOutcome.ProceedAutoRun,
  proceed_auto_run_low: ToolConfirmationOutcome.ProceedAutoRunLow,
  proceed_auto_run_medium: ToolConfirmationOutcome.ProceedAutoRunMedium,
  proceed_auto_run_high: ToolConfirmationOutcome.ProceedAutoRunHigh,
  proceed_new_session: ToolConfirmationOutcome.ProceedNewSession,
  proceed_new_session_low: ToolConfirmationOutcome.ProceedNewSessionLow,
  proceed_new_session_medium: ToolConfirmationOutcome.ProceedNewSessionMedium,
  proceed_new_session_high: ToolConfirmationOutcome.ProceedNewSessionHigh,
  proceed_edit: ToolConfirmationOutcome.ProceedEdit,
  // The Droid SDK exposes Cancel as its only refusal outcome.
  refuse: ToolConfirmationOutcome.Cancel,
  cancel: ToolConfirmationOutcome.Cancel,
};

// The Droid daemon asks through its own handler callbacks while DROIDEX decides
// in its own vocabulary, so this is the only place the two shapes meet.
export function droidInteractionHandlers(
  ref: { id: string; autonomy?: Autonomy },
  interactions: ProviderInteractions,
): { permissionHandler: ClientPermissionHandler; askUserHandler: ClientAskUserHandler } {
  return {
    permissionHandler: async (params) => {
      const toolUses = effectivePermissionToolUses(params);
      // A single callback may cover several tools; every one must be an edit.
      if (
        ref.autonomy === 'low' &&
        toolUses.length > 0 &&
        toolUses.every(isEditToolUse) &&
        !interactions.requiresApprovalReview?.('edit', params)
      )
        return ToolConfirmationOutcome.ProceedOnce;
      // Bypass skips Droid's remaining permission and safety confirmations while
      // keeping interactive plan/mission reviews, owned MCP policies, and DROIDEX
      // policy gates intact.
      if (
        ref.autonomy === 'bypass' &&
        interactions.isActive() &&
        toolUses.length > 0 &&
        !toolUses.some(isPlanOrMissionToolUse) &&
        !toolUses.some(isOwnedMcpToolUse) &&
        !toolUses.some((toolUse) =>
          interactions.requiresApprovalReview?.(
            droidPermissionKind(confirmationDetails(toolUse).type),
            params,
          ),
        )
      )
        return ToolConfirmationOutcome.ProceedOnce;
      return permissionResult(DROID_OUTCOMES[await requestApproval(ref.id, params, interactions)]);
    },
    askUserHandler: async (params) => {
      const result = await interactions.requestQuestion(askedQuestions(params));
      return {
        cancelled: result.cancelled,
        answers: result.answers.map(({ index, question, selected, custom }) => ({
          index,
          question,
          answer: [...selected, ...(custom ? [custom] : [])].join('\n'),
        })),
      };
    },
  };
}

function permissionResult(outcome: PublicDroidOutcome): RequestPermissionHandlerResult {
  if (outcome === ToolConfirmationOutcome.ProceedEdit)
    return { selectedOption: outcome, editedSpecContent: '' };
  return outcome;
}

async function requestApproval(
  appSessionId: string,
  params: RequestPermissionRequestParams,
  interactions: ProviderInteractions,
): Promise<PermissionOutcome> {
  const asked = withoutUnasked(params, interactions);
  const signature = permissionSignature(asked);
  return await interactions.requestApproval({
    request: classifyPermission(
      appSessionId,
      nextInteractionRequestId(),
      asked,
      interactions.sessionFolder?.(),
    ),
    confirmationType: confirmationType(asked),
    ...(signature ? { signature } : {}),
    mcpTools: mcpPermissionTargets(asked),
    pcRuns: effectivePermissionToolUses(asked)
      .flatMap((use) => mcpPermissionTargets({ toolUses: [use] }))
      .filter(isRunOnTool),
  });
}

/** Droid asks once for all the calls of a step, which would judge a command by the tool called beside it. */
function withoutUnasked(
  params: RequestPermissionRequestParams,
  interactions: ProviderInteractions,
): RequestPermissionRequestParams {
  const toolUses = params.toolUses.filter((use) => {
    const targets = mcpPermissionTargets({ toolUses: [use] });
    return (
      targets.length === 0 || !targets.every((tool) => interactions.runsUnasked?.(tool) === true)
    );
  });
  return toolUses.length > 0 ? { ...params, toolUses } : params;
}

function isEditToolUse(toolUse: Record<string, unknown>): boolean {
  const type = confirmationDetails(toolUse).type;
  return type === 'edit' || type === 'create' || type === 'apply_patch';
}

function isPlanOrMissionToolUse(toolUse: Record<string, unknown>): boolean {
  const type = confirmationDetails(toolUse).type;
  return type === 'exit_spec_mode' || type === 'propose_mission' || type === 'start_mission_run';
}

function isOwnedMcpToolUse(toolUse: Record<string, unknown>): boolean {
  const details = confirmationDetails(toolUse);
  if (details.type !== 'mcp_tool') return false;
  const serverName = typeof details.serverName === 'string' ? details.serverName : '';
  const toolName = typeof details.toolName === 'string' ? details.toolName : '';
  const split = splitNamespacedTool(toolName, serverName);
  return (
    (serverName !== '' && MCP_SERVER_DESCRIPTIONS.has(normalizeMcpServerName(serverName))) ||
    (split.serverName !== '' &&
      MCP_SERVER_DESCRIPTIONS.has(normalizeMcpServerName(split.serverName)))
  );
}

function confirmationDetails(toolUse: Record<string, unknown>): Record<string, unknown> {
  return objectValue(toolUse.details) ?? {};
}

// The daemon omits `questions` entirely for an empty questionnaire and omits
// `options` for free-text answers, neither of which the declared type reflects.
// Its `topic` is the short label the card shows as the question's header.
function askedQuestions(params: AskUserRequestParams): SessionQuestion['questions'] {
  const asked: {
    questions?: { index: number; topic?: string; question: string; options?: string[] }[];
  } = params;
  return (asked.questions ?? []).map((question) => {
    const header = question.topic?.trim();
    return {
      index: question.index,
      question: question.question,
      ...(header ? { header } : {}),
      options: (question.options ?? []).map((label) => ({ label })),
    };
  });
}
