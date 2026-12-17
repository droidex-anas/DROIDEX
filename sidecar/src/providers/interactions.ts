import type {
  PermissionOutcome,
  PermissionRequest,
  QuestionAnswer,
  SessionQuestion,
  SessionSummary,
} from '@droidex/protocol';

// An approval a provider runtime needs from the user, in DROIDEX's own terms:
// the request the renderer receives, plus what the session layer decides with.
export interface ProviderApprovalRequest {
  request: PermissionRequest;
  // Provider confirmation discriminator; drives the mission phase transitions.
  confirmationType: string;
  // Stable key for an always-allow grant; absent when the request cannot earn one.
  signature?: string;
  // A cancelled callback must not create a card after an async policy check.
  signal?: AbortSignal;
  // The MCP server and tool of every tool the request covers, when each is one.
  // The policies for DROIDEX's own servers approve their tools by the chat's
  // autonomy, and a request only when they approve every tool in it.
  mcpTools?: { serverName: string; toolName: string; input?: unknown }[];
  /** Provider-verified action the owner could perform without a permission prompt. */
  canApproveFor?: (actor: SessionSummary) => boolean;
}

export interface ProviderQuestionAnswers {
  cancelled: boolean;
  answers: QuestionAnswer[];
}

// A session's side of the user interactions a provider runtime needs. Provider
// adapters translate their own callbacks into these two calls and nothing else.
export interface ProviderInteractions {
  /** Turn policy can veto a provider's local autonomy shortcut. */
  requiresApprovalReview?(kind: PermissionRequest['kind'], raw: unknown): boolean;
  isBlockedDuringAutoFix?(kind: PermissionRequest['kind'], raw: unknown): boolean;
  sessionFolder?(): string | undefined;
  requestApproval(approval: ProviderApprovalRequest): Promise<PermissionOutcome>;
  requestQuestion(
    questions: SessionQuestion['questions'],
    validateTyped?: (index: number, answer: string) => void,
    signal?: AbortSignal,
  ): Promise<ProviderQuestionAnswers>;
  isActive(): boolean;
  // The turn that raised them ended before the user answered: settle every
  // request this session is still waiting on and take its card off the screen.
  cancelPending(): void;
}

// One sequence for every interaction request, so two providers in the same
// runtime can never mint the same request id.
let requestSequence = 0;
export function nextInteractionRequestId(): string {
  return `req-${Date.now().toString(36)}-${(requestSequence++).toString(36)}`;
}
