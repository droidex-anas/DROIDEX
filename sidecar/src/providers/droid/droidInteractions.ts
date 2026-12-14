import {
  ToolConfirmationOutcome,
  ToolConfirmationType,
  type ClientAskUserHandler,
  type AskUserRequestParams,
  type ClientPermissionHandler,
  type RequestPermissionRequestParams,
  type RequestPermissionHandlerResult,
} from '@factory/droid-sdk/node';

import {
  effectivePermissionToolUses,
  mcpPermissionTargets,
} from '../../automations/permissionPolicy.js';
import { classifyPermission, confirmationType, permissionSignature } from './droidPermissions.js';
import type {
  Autonomy,
  PermissionOutcome,
  SessionQuestion,
  SessionSummary,
} from '@droidex/protocol';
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
      return permissionResult(
        DROID_OUTCOMES[await requestApproval(ref.id, params, interactions, toolUses)],
      );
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
  toolUses: Record<string, unknown>[],
): Promise<PermissionOutcome> {
  const signature = permissionSignature(params);
  return await interactions.requestApproval({
    request: classifyPermission(
      appSessionId,
      nextInteractionRequestId(),
      params,
      interactions.sessionFolder?.(),
    ),
    confirmationType: confirmationType(params),
    canApproveFor: (actor) =>
      toolUses.length > 0 && toolUses.every((toolUse) => canActorApproveToolUse(actor, toolUse)),
    ...(signature ? { signature } : {}),
    mcpTools: mcpPermissionTargets(params),
  });
}

function isEditToolUse(toolUse: Record<string, unknown>): boolean {
  const type = confirmationDetails(toolUse).type;
  return type === 'edit' || type === 'create' || type === 'apply_patch';
}

function canActorApproveToolUse(actor: SessionSummary, toolUse: Record<string, unknown>): boolean {
  const details = confirmationDetails(toolUse);
  if (isEditToolUse(toolUse))
    return actor.autonomy === 'high' || (actor.provider === 'droid' && actor.autonomy !== 'off');
  if (details.type !== ToolConfirmationType.Execute) return false;
  return (
    (actor.provider === 'droid' && actor.autonomy === 'medium' && details.impactLevel === 'low') ||
    (actor.autonomy === 'high' &&
      (details.impactLevel === 'low' || details.impactLevel === 'medium'))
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
