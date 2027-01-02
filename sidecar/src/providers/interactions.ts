import type {
  PermissionOutcome,
  PermissionRequest,
  QuestionAnswer,
  SessionQuestion,
} from '@droidex/protocol';

export interface McpToolCall {
  serverName: string;
  toolName: string;
  input?: unknown;
}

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
  mcpTools?: McpToolCall[];
  // Every run_on in the request, when a command or an edit beside it keeps mcpTools empty.
  pcRuns?: McpToolCall[];
}

export interface ProviderQuestionAnswers {
  cancelled: boolean;
  answers: QuestionAnswer[];
}

export interface AskedWhileWorking {
  /** The question's row in the transcript, which its answer settles. */
  toolUseId: string;
  /** Words the answer as the user's message to the agent. */
  answerMessage: (answers: QuestionAnswer[]) => string;
}

/** One question's answer as a line of text: what was picked, then what was typed. */
export function answerText({ selected, custom }: QuestionAnswer): string {
  return [...selected, ...(custom ? [custom] : [])].join(', ');
}

/** How a question asked while working ended: answered, dismissed, or answered and then stopped. */
export type QuestionOutcome = QuestionAnswer[] | 'dismissed' | 'unsent';

// A session's side of the user interactions a provider runtime needs. Provider
// adapters translate their own callbacks into these calls and nothing else.
export interface ProviderInteractions {
  /** Turn policy can veto a provider's local autonomy shortcut. */
  requiresApprovalReview?(kind: PermissionRequest['kind'], raw: unknown): boolean;
  isBlockedDuringAutoFix?(kind: PermissionRequest['kind'], raw: unknown): boolean;
  /** A tool that needs no one's yes, so a request that bundles it with others is about the others. */
  runsUnasked?(tool: { serverName: string; toolName: string }): boolean;
  sessionFolder?(): string | undefined;
  requestApproval(approval: ProviderApprovalRequest): Promise<PermissionOutcome>;
  requestQuestion(
    questions: SessionQuestion['questions'],
    validateTyped?: (index: number, answer: string) => void,
    signal?: AbortSignal,
  ): Promise<ProviderQuestionAnswers>;
  // A question the agent asks without stopping. It outlives the turn that asked.
  askWhileWorking?(questions: SessionQuestion['questions'], asked: AskedWhileWorking): void;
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
