import { isAutomationMutationTool, permissionTarget } from '../../automations/permissionPolicy.js';
// How DROIDEX's autonomy levels and approval cards meet Claude Code's
// permission callback. Nothing here may resolve to null or undefined: the SDK
// treats that as "the host answered out of band" and parks the tool call for
// the worker's whole deadline.
import type {
  CanUseTool,
  Options,
  PermissionMode,
  PermissionResult,
} from '@anthropic-ai/claude-agent-sdk';

import { mcpGrantSignature } from '../../mcpGrant.js';
import type { Autonomy, PermissionKind, SessionQuestion } from '@droidex/protocol';
import { SESSIONS_MCP_SERVER_NAME, sessionsToolDisplay } from '../../sessionsMcpPolicy.js';
import { nextInteractionRequestId, type ProviderInteractions } from '../interactions.js';

export function claudePermissionMode(autonomy: Autonomy): PermissionMode {
  if (autonomy === 'high' || autonomy === 'bypass') return 'bypassPermissions';
  if (autonomy === 'medium') return 'auto';
  if (autonomy === 'low') return 'acceptEdits';
  return 'default';
}

/** The level that runs a saved chat as Claude Code last did, or undefined for a mode with none. */
export function autonomyOfClaudeMode(mode: unknown): Autonomy | undefined {
  if (mode === 'bypassPermissions') return 'bypass';
  if (mode === 'auto') return 'medium';
  if (mode === 'acceptEdits') return 'low';
  if (mode === 'default' || mode === 'dontAsk') return 'off';
  return undefined;
}

// Auto lets the CLI's classifier approve a tool before canUseTool is asked,
// which would skip the rule DROIDEX keeps for its session tools. Asking hands
// those calls to canUseTool.
export const CLAUDE_SESSIONS_TOOL_HOOKS: Options['hooks'] = {
  PreToolUse: [
    {
      matcher: `mcp__${SESSIONS_MCP_SERVER_NAME}__.*`,
      hooks: [
        (input) =>
          Promise.resolve(
            input.permission_mode === 'auto'
              ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } }
              : {},
          ),
      ],
    },
  ],
};

const TOOL_KINDS: Record<string, PermissionKind> = {
  Bash: 'exec',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Write: 'create',
};

interface ToolCall {
  toolName: string;
  input: Record<string, unknown>;
  /** Where a command starts: the agent's shell keeps its folder from one call to the next. */
  cwd?: string;
}

/** The folder of each command by its tool-use ID, which only the hook is told. */
export type CommandFolders = Map<string, string>;

function requiresOwnedAutomationReview(toolName: string): boolean {
  const { serverName, toolName: mcpToolName } = mcpTarget(toolName);
  return isAutomationMutationTool(serverName, mcpToolName);
}

export function claudeAutoFixHook(
  interactions: ProviderInteractions,
  folders?: CommandFolders,
): NonNullable<NonNullable<Options['hooks']>['PreToolUse']>[number] {
  return {
    hooks: [
      (event) => {
        if (event.hook_event_name !== 'PreToolUse') return Promise.resolve({});
        const { tool_name: toolName, tool_input: input, cwd } = event;
        const kind = permissionKind(toolName);
        if (kind === 'exec') folders?.set(event.tool_use_id, cwd);
        const raw = { toolName, input, cwd };
        if (!interactions.isBlockedDuringAutoFix?.(kind, raw)) {
          // Full access and bypass otherwise skip canUseTool entirely.
          if (
            !requiresOwnedAutomationReview(toolName) &&
            !interactions.requiresApprovalReview?.(kind, raw)
          )
            return Promise.resolve({});
          return Promise.resolve({
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' },
          });
        }
        return Promise.resolve({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason:
              'This action is not allowed during Auto-fix. DROIDEX already watches the PR and wakes you with its news.',
          },
        });
      },
    ],
  };
}

const INTERRUPTED = Symbol('interrupted');
const AUTOMATIC_ALLOW = Symbol('automatic allow');

// DROIDEX answers these by itself or for the user, so the agent is not told that the user did.
const NOT_LET_RUN =
  'DROIDEX did not let this step run. If your instructions name a tool for it, use that. Do not try it again as it is.';
const WAIT_FOR_REVIEW = 'Stop here and wait for the user to review the plan.';

type CanUseToolOptions = Parameters<CanUseTool>[2];

export function claudeCanUseTool(
  appSessionId: string,
  interactions: ProviderInteractions,
  isPlanning: () => boolean,
  getAutonomy: () => Autonomy,
  folders?: CommandFolders,
): CanUseTool {
  const allowsAutomatically = (call: ToolCall, options: CanUseToolOptions): boolean => {
    const level = getAutonomy();
    const kind = permissionKind(call.toolName);
    return (
      !isPlanning() &&
      !requiresOwnedAutomationReview(call.toolName) &&
      !interactions.requiresApprovalReview?.(kind, call) &&
      (level === 'high' ||
        level === 'bypass' ||
        (level === 'low' && !options.matchedAskRule && (kind === 'edit' || kind === 'create')))
    );
  };
  const decide = (
    call: ToolCall,
    options: CanUseToolOptions,
  ): Promise<PermissionResult | typeof AUTOMATIC_ALLOW> => {
    const { toolName, input } = call;
    if (toolName === 'ExitPlanMode')
      return reviewPlan(appSessionId, input, options.signal, interactions, isPlanning());
    if (toolName === 'AskUserQuestion') return askUserQuestion(input, options.signal, interactions);
    // A callback can arrive while the live mode control request is in flight.
    // Auto classifier refusals and Spec still need their existing review path.
    if (allowsAutomatically(call, options)) return Promise.resolve(AUTOMATIC_ALLOW);
    return approveTool(appSessionId, call, options, interactions);
  };
  return async (toolName, input, options): Promise<PermissionResult> => {
    const call = { toolName, input, cwd: folders?.get(options.toolUseID) };
    let decision = options.signal.aborted
      ? INTERRUPTED
      : await Promise.race([decide(call, options), interrupted(options.signal)]);
    if (decision === AUTOMATIC_ALLOW) {
      // Revocation can cross the await even when no approval card was needed.
      if (options.signal.aborted) decision = INTERRUPTED;
      else if (allowsAutomatically(call, options)) return { behavior: 'allow' };
      else
        decision = await Promise.race([
          approveTool(appSessionId, call, options, interactions),
          interrupted(options.signal),
        ]);
    }
    if (decision !== INTERRUPTED && !options.signal.aborted) return decision;
    return {
      behavior: 'deny',
      message: 'The turn was stopped before this was answered.',
      interrupt: true,
    };
  };
}

// The plan reaches the user as DROIDEX's own Spec card, so the call itself is
// always denied: allowing it would let the model act on a plan nobody has read,
// and the SDK offers no other way to hand the plan over. Approving switches the
// session out of plan mode before this returns, so the refusal that carries the
// verdict is also what starts the work.
async function reviewPlan(
  appSessionId: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
  interactions: ProviderInteractions,
  planning: boolean,
): Promise<PermissionResult> {
  const plan = text(input.plan);
  // A plan submitted outside Spec is not a review the user asked for.
  if (!planning || !plan) return deny(WAIT_FOR_REVIEW);
  const outcome = await interactions.requestApproval({
    request: {
      appSessionId,
      requestId: nextInteractionRequestId(),
      kind: 'spec',
      canAlwaysAllow: false,
      title: 'Plan ready for review',
      detail: plan,
      plan,
      raw: { toolName: 'ExitPlanMode', input },
    },
    confirmationType: CONFIRMATION_TYPES.spec,
    signal,
  });
  if (!outcome.startsWith('proceed')) return deny(WAIT_FOR_REVIEW);
  return deny('The user approved the plan. Plan mode is off: start implementing it now.');
}

async function approveTool(
  appSessionId: string,
  call: ToolCall,
  options: CanUseToolOptions,
  interactions: ProviderInteractions,
): Promise<PermissionResult> {
  const { toolName, input } = call;
  const kind = permissionKind(toolName);
  const mcp = kind === 'mcp' ? mcpTarget(toolName) : undefined;
  const signature = permissionSignature(kind, mcp, input);
  const display = mcp
    ? sessionsToolDisplay(mcp.serverName, mcp.toolName, input, interactions.sessionFolder?.())
    : null;
  const canAlwaysAllow = Boolean(signature) && !options.suppressAlwaysAllowRule;
  const outcome = await interactions.requestApproval({
    request: {
      appSessionId,
      requestId: nextInteractionRequestId(),
      kind,
      canAlwaysAllow,
      title:
        display?.title ?? options.title ?? options.description ?? options.displayName ?? toolName,
      detail: display?.detail ?? describeInput(input),
      raw: call,
    },
    confirmationType: CONFIRMATION_TYPES[kind],
    signal: options.signal,
    ...(signature ? { signature } : {}),
    ...(mcp ? { mcpTools: [permissionTarget(mcp, input)] } : {}),
  });
  if (outcome === 'cancel')
    return { behavior: 'deny', message: 'The user stopped this tool.', interrupt: true };
  if (!outcome.startsWith('proceed'))
    return deny(
      interactions.requiresApprovalReview?.(kind, call)
        ? NOT_LET_RUN
        : 'The user declined this tool.',
    );
  // A grant narrower than the whole MCP tool stays DROIDEX's to match: the
  // CLI's own rule would name the tool and allow every later call of it.
  const cliMayRemember = !mcp || signature === `mcp::${mcp.serverName}::${mcp.toolName}`;
  return {
    behavior: 'allow',
    ...(outcome === 'proceed_always' && canAlwaysAllow && cliMayRemember && options.suggestions
      ? { updatedPermissions: options.suggestions }
      : {}),
  };
}

async function askUserQuestion(
  input: Record<string, unknown>,
  signal: AbortSignal,
  interactions: ProviderInteractions,
): Promise<PermissionResult> {
  const asked = askedQuestions(input);
  if (asked.length === 0) return deny('No question was asked.');
  const { cancelled, answers } = await interactions.requestQuestion(asked, undefined, signal);
  if (cancelled) return deny('The user dismissed the question.');
  const byQuestion: Record<string, string> = {};
  for (const answer of answers) {
    const question = asked.find((question) => question.index === answer.index);
    if (!question) continue;
    byQuestion[question.question] = [
      ...answer.selected,
      ...(answer.custom ? [answer.custom] : []),
    ].join(', ');
  }
  return { behavior: 'allow', updatedInput: { ...input, answers: byQuestion } };
}

interface AskedQuestion {
  question?: unknown;
  header?: unknown;
  multiSelect?: unknown;
  options?: { label?: unknown; description?: unknown }[];
}

function askedQuestions(input: Record<string, unknown>): SessionQuestion['questions'] {
  const questions = Array.isArray(input.questions) ? (input.questions as AskedQuestion[]) : [];
  return questions.flatMap((asked, index) =>
    typeof asked.question === 'string'
      ? [
          {
            index,
            question: asked.question,
            ...(typeof asked.header === 'string' ? { header: asked.header } : {}),
            ...(typeof asked.multiSelect === 'boolean' ? { multiSelect: asked.multiSelect } : {}),
            options: (asked.options ?? []).flatMap((option) =>
              typeof option.label === 'string'
                ? [
                    {
                      label: option.label,
                      ...(typeof option.description === 'string'
                        ? { description: option.description }
                        : {}),
                    },
                  ]
                : [],
            ),
          },
        ]
      : [],
  );
}

const CONFIRMATION_TYPES: Record<PermissionKind, string> = {
  edit: 'edit',
  exec: 'exec',
  create: 'create',
  apply_patch: 'apply_patch',
  mcp: 'mcp_tool',
  spec: 'exit_spec_mode',
  other: 'other',
};

function permissionKind(toolName: string): PermissionKind {
  return TOOL_KINDS[toolName] ?? (toolName.startsWith('mcp__') ? 'mcp' : 'other');
}

// An MCP tool reaches this callback namespaced as `mcp__<server>__<tool>`.
function mcpTarget(toolName: string): { serverName: string; toolName: string } {
  const match = /^mcp__([^_].*?)__([^_].*)$/i.exec(toolName);
  return match ? { serverName: match[1], toolName: match[2] } : { serverName: '', toolName };
}

// The key an "always allow" grant is stored under, scoped exactly the way Droid
// scopes its own (normalize.ts): a command, a file path, or an MCP server and
// tool. A DROIDEX automation mutation adds its arguments and session_send the
// chat it messages, so one grant cannot authorize a later call that does
// something else. An empty result leaves the request ineligible for
// always-allow.
function permissionSignature(
  kind: PermissionKind,
  mcp: { serverName: string; toolName: string } | undefined,
  input: Record<string, unknown>,
): string | undefined {
  if (kind === 'exec') return text(input.command) && `exec::${String(input.command)}`;
  if (kind === 'edit' || kind === 'create') {
    const path = text(input.file_path) ?? text(input.notebook_path);
    return path ? `${kind}::${path}` : undefined;
  }
  if (!mcp) return undefined;
  return mcpGrantSignature(mcp.serverName, mcp.toolName, input) || undefined;
}

function describeInput(input: Record<string, unknown>): string {
  const concrete = text(input.command) ?? text(input.file_path) ?? text(input.notebook_path);
  if (concrete) return concrete;
  return Object.entries(input)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join('\n');
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function deny(message: string): PermissionResult {
  return { behavior: 'deny', message };
}

function interrupted(signal: AbortSignal): Promise<typeof INTERRUPTED> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(INTERRUPTED);
      return;
    }
    signal.addEventListener('abort', () => {
      resolve(INTERRUPTED);
    });
  });
}
