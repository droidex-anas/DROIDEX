// How DROIDEX's autonomy levels and approval cards meet Codex's approval
// protocol: the sandbox a thread and a turn run under, the decision sent back
// for an approval request, and the answers sent back for a mid-turn question.
import type {
  Autonomy,
  BotToolRole,
  PermissionKind,
  PermissionOutcome,
  QuestionAnswer,
  SessionQuestion,
} from '@droidex/protocol';
import type { ProjectRole } from '../../projects/projectMcpPolicy.js';
import {
  answerText,
  nextInteractionRequestId,
  type ProviderInteractions,
} from '../interactions.js';
import { objectValue, stringValue } from '../../values.js';
import { mcpElicitation } from '../mcpElicitation.js';
import type { AppServerClient, JsonRpcId } from './appServer.js';
import type { FileUpdateChange, ThreadItem } from './codexItems.js';

export type AskForApproval = 'untrusted' | 'on-request' | 'never';
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export type SandboxPolicy =
  | { type: 'dangerFullAccess' }
  | { type: 'readOnly'; networkAccess: boolean }
  | {
      type: 'workspaceWrite';
      writableRoots: string[];
      networkAccess: boolean;
      excludeTmpdirEnvVar: boolean;
      excludeSlashTmp: boolean;
    };

// Low keeps command approvals while the adapter accepts eligible workspace edits.
const AUTONOMY: Record<Autonomy, { approvalPolicy: AskForApproval; sandbox: SandboxMode }> = {
  off: { approvalPolicy: 'untrusted', sandbox: 'read-only' },
  low: { approvalPolicy: 'untrusted', sandbox: 'workspace-write' },
  medium: { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
  high: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
  bypass: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
};

/**
 * The level nearest to how Codex last ran a saved chat, never one that allows
 * more: Codex pairs policies and sandboxes that no level has.
 */
export function autonomyOfCodexTurn(
  approvalPolicy: unknown,
  sandbox: unknown,
): Autonomy | undefined {
  if (sandbox === 'read-only') return 'off';
  if (sandbox !== 'workspace-write' && sandbox !== 'danger-full-access') return undefined;
  if (approvalPolicy === 'untrusted') return 'low';
  return sandbox === 'danger-full-access' && approvalPolicy === 'never' ? 'high' : 'medium';
}

/** The role a session launched with, which bounds what its autonomy can reach. */
export type LaunchRole = ProjectRole['role'] | BotToolRole;

export function isBotRole(role: LaunchRole | undefined): role is BotToolRole {
  return role === 'home' || role === 'reader' || role === 'writer';
}

// A Project rescue and a Bot reader only read, whatever autonomy the chat shows:
// they never ask to leave the read-only sandbox, so nothing can approve a write.
const READ_ONLY = { approvalPolicy: 'never', sandbox: 'read-only' } as const;

/**
 * How Codex runs a turn at this level. An Auto-fix turn asks DROIDEX about each
 * command that is not plainly safe, and keeps the access of the chat's level: a
 * sandbox would cut `gh` and `git push` off from the network.
 */
export function codexAutonomy(
  autonomy: Autonomy,
  role?: LaunchRole,
  autoFix = false,
): {
  approvalPolicy: AskForApproval;
  sandbox: SandboxMode;
} {
  if (role === 'rescue' || role === 'reader') return READ_ONLY;
  // Home and a Bot writer never lose their sandbox. From medium DROIDEX lets them out for any step it does not gate.
  const boxed = isBotRole(role) && (autonomy === 'high' || autonomy === 'bypass');
  const access = AUTONOMY[boxed ? 'medium' : autonomy];
  return autoFix ? { ...access, approvalPolicy: 'untrusted' } : access;
}

// `thread/start` takes the coarse sandbox enum; `turn/start` takes this richer
// union for the same intent, so each call site gets the shape it accepts. A Bot
// chat writes its own folder alone, not the temporary ones.
export function codexSandboxPolicy(sandbox: SandboxMode, role?: LaunchRole): SandboxPolicy {
  if (sandbox === 'danger-full-access') return { type: 'dangerFullAccess' };
  if (sandbox === 'read-only') return { type: 'readOnly', networkAccess: false };
  const ownFolderOnly = isBotRole(role);
  return {
    type: 'workspaceWrite',
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: ownFolderOnly,
    excludeSlashTmp: ownFolderOnly,
  };
}

/**
 * Who answers a Bot session's approvals: the user, through Bot's decisions.
 * Codex would otherwise let its own reviewer model approve eligible
 * escalations. Other chats keep the reviewer the user configured.
 */
export function codexReviewer(role: LaunchRole | undefined): { approvalsReviewer?: 'user' } {
  return isBotRole(role) ? { approvalsReviewer: 'user' } : {};
}

/**
 * Config a Bot thread opens and resumes with. Hooks run the user's commands
 * and can answer approvals; plugins, apps, the browser and computer use bring
 * tools outside the role's own, and the permissions tool asks for grants that
 * outlast one action. The workspace-write settings are the ones the
 * coarse sandbox at `thread/start` reads, so the user's config cannot widen them.
 */
export const BOT_THREAD_CONFIG = {
  'features.hooks': false,
  'features.plugins': false,
  'features.apps': false,
  'features.browser_use': false,
  'features.in_app_browser': false,
  'features.computer_use': false,
  'features.request_permissions_tool': false,
  // Pages as they are now, not Codex's saved copies of them.
  web_search: 'live',
  'sandbox_workspace_write.writable_roots': [],
  'sandbox_workspace_write.network_access': false,
  'sandbox_workspace_write.exclude_tmpdir_env_var': true,
  'sandbox_workspace_write.exclude_slash_tmp': true,
} as const;

// `decline` lets the turn continue with something else; `cancel` ends it. They
// are not synonyms, and mapping every refusal to `cancel` would abort turns the
// user only meant to redirect.
type ApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel';

export interface CodexApproval {
  kind: Extract<PermissionKind, 'exec' | 'edit' | 'create' | 'other'>;
  title: string;
  detail: string;
  diff?: string;
  // The key an always-allow grant is stored under; absent leaves the request
  // ineligible for one.
  signature?: string;
  raw: CommandApproval | FileChangeApproval | PermissionsApproval;
}

interface PermissionsApproval {
  threadId: string;
  turnId: string;
  itemId: string;
  reason?: string | null;
  permissions: { network?: unknown; fileSystem?: unknown };
}

interface CommandApproval {
  threadId: string;
  turnId: string;
  itemId: string;
  command?: string | null;
  reason?: string | null;
  commandActions?: { command: string }[] | null;
}

interface FileChangeApproval {
  changes?: Pick<FileUpdateChange, 'path' | 'kind'>[];
  itemId: string;
  threadId: string;
  turnId: string;
  grantRoot?: string | null;
  reason?: string | null;
}

// What the user is being asked to allow. A command request describes itself; a
// file-change request carries no description at all, so the open item the event
// mapper is tracking is the only thing that can name the files.
function commandApproval(params: CommandApproval): CodexApproval {
  const actions = params.commandActions ?? [];
  const command = params.command ?? actions.map((action) => action.command).join('; ');
  // The grant key is the exact action list, serialized: two different lists can
  // join into the same string, and one grant must never cover the other.
  const grant = params.command ?? (actions.length > 0 ? JSON.stringify(actions) : '');
  return {
    kind: 'exec',
    title: params.reason ?? '',
    detail: command,
    ...(grant ? { signature: `exec::${grant}` } : {}),
    raw: params,
  };
}

// What a pending file change is about, read off the item Codex is tracking.
export interface FileChangeDetail {
  detail: string;
  changes?: Pick<FileUpdateChange, 'path' | 'kind'>[];
  diff?: string;
  // Every file in the change is a new one.
  creates?: boolean;
}

function fileChangeApproval(
  params: FileChangeApproval,
  change: FileChangeDetail | undefined,
): CodexApproval {
  const files = change?.detail;
  return {
    kind: change?.creates ? 'create' : 'edit',
    title: params.reason ?? '',
    detail: files ?? '',
    ...(change?.diff !== undefined ? { diff: change.diff } : {}),
    // One that also asks for a whole folder is not a grant for these files alone.
    ...(files && !params.grantRoot ? { signature: `edit::${files}` } : {}),
    raw: change?.changes ? { ...params, changes: change.changes } : params,
  };
}

async function decideApproval(
  appSessionId: string,
  interactions: ProviderInteractions,
  approval: CodexApproval,
  signal: AbortSignal,
): Promise<ApprovalDecision> {
  const outcome = await interactions.requestApproval({
    signal,
    request: {
      appSessionId,
      requestId: nextInteractionRequestId(),
      kind: approval.kind,
      title: approval.title,
      detail: approval.detail,
      canAlwaysAllow: Boolean(approval.signature),
      ...(approval.diff !== undefined ? { diff: approval.diff } : {}),
      raw: approval.raw,
    },
    confirmationType: approval.kind,
    ...(approval.signature ? { signature: approval.signature } : {}),
  });
  return approvalDecision(outcome);
}

function approvalDecision(outcome: PermissionOutcome): ApprovalDecision {
  if (outcome === 'proceed_always') return 'acceptForSession';
  if (outcome === 'cancel') return 'cancel';
  return outcome.startsWith('proceed') ? 'accept' : 'decline';
}

interface RequestedQuestion {
  id: string;
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string }[] | null;
}

// Codex keys answers by question id and preserves each selection.
// An empty map is the cancellation.
async function answerQuestions(
  interactions: ProviderInteractions,
  questions: RequestedQuestion[],
  signal: AbortSignal,
): Promise<Record<string, { answers: string[] }>> {
  const { cancelled, answers } = await interactions.requestQuestion(
    questions.map((asked, index) => ({
      index,
      question: asked.question,
      options: asked.options ?? [],
      ...(asked.header !== undefined ? { header: asked.header } : {}),
      ...(asked.multiSelect !== undefined ? { multiSelect: asked.multiSelect } : {}),
    })),
    undefined,
    signal,
  );
  if (cancelled) return {};
  const byId: Record<string, { answers: string[] }> = {};
  for (const answer of answers) {
    const id = questions[answer.index]?.id;
    if (id) byId[id] = { answers: [...answer.selected, ...(answer.custom ? [answer.custom] : [])] };
  }
  return byId;
}

// What Codex asked with `request_user_input_async`. The questions ride on the
// message that shows them and no request waits for a reply: Codex reads the
// answer from the user's next message.
export function askedWhileWorking(
  item: ThreadItem,
): { id: string; questions: SessionQuestion['questions'] } | undefined {
  if (item.type !== 'agentMessage' || !Array.isArray(item.questions)) return undefined;
  const questions = item.questions.flatMap((asked: unknown, index) => {
    const { title, options } = objectValue(asked) ?? {};
    if (typeof title !== 'string') return [];
    const labels = Array.isArray(options)
      ? options.filter((option) => typeof option === 'string')
      : [];
    return [{ index, question: title, options: labels.map((label) => ({ label })) }];
  });
  return questions.length ? { id: item.id, questions } : undefined;
}

// Several questions can be open at once, so each answer quotes its own. Codex
// acts on `$skill` and `@plugin` names in a message unless `Re:` opens the quote.
export function answerWhileWorking(answers: QuestionAnswer[]): string {
  return answers
    .map((answer) => {
      const { question } = answer;
      const quote = (/[$@]/.test(question) ? `Re: ${question}` : question).replaceAll('\n', '\n> ');
      return `> ${quote}\n\n${answerText(answer)}`;
    })
    .join('\n\n');
}

// One session's prompt channel: the approval, question and tool requests Codex
// sends, and the cards they are waiting on. A turn that ends first has to take
// its own off the screen, since settling only Codex's side would leave the
// prompt and its waiter behind, under the next turn.
export class OpenPrompts {
  private readonly pending = new Map<
    JsonRpcId,
    { threadId: string | undefined; controller: AbortController }
  >();

  // Codex grants requested permissions for the rest of a turn or session,
  // never for one action, so a Bot session refuses every such request.
  constructor(
    private readonly appSessionId: string,
    private readonly interactions: ProviderInteractions,
    private readonly refusesPermissionGrants = false,
  ) {}

  // File-change requests take their paths and diff from the tracked item.
  register(
    client: Pick<AppServerClient, 'onRequest' | 'onNotification'>,
    fileDetail: (itemId: string) => FileChangeDetail | undefined,
    canAutoApprove: (approval: CodexApproval) => boolean,
  ): void {
    client.onNotification('serverRequest/resolved', (params) => {
      const id = objectValue(params)?.requestId;
      if (typeof id === 'number' || typeof id === 'string')
        this.pending.get(id)?.controller.abort();
    });
    const decide = async (
      id: JsonRpcId,
      threadId: string,
      approval: CodexApproval,
    ): Promise<ApprovalDecision> => {
      if (
        canAutoApprove(approval) &&
        !this.interactions.requiresApprovalReview?.(approval.kind, approval.raw)
      )
        return 'accept';
      return this.ask(id, threadId, (signal) =>
        decideApproval(this.appSessionId, this.interactions, approval, signal),
      );
    };
    client.onRequest('item/commandExecution/requestApproval', async (params, id) => {
      const request = params as CommandApproval;
      return { decision: await decide(id, request.threadId, commandApproval(request)) };
    });
    client.onRequest('item/fileChange/requestApproval', async (params, id) => {
      const request = params as FileChangeApproval;
      return {
        decision: await decide(
          id,
          request.threadId,
          fileChangeApproval(request, fileDetail(request.itemId)),
        ),
      };
    });
    client.onRequest('item/permissions/requestApproval', async (params, id) => {
      if (this.refusesPermissionGrants) return { permissions: {}, scope: 'turn' };
      const request = params as PermissionsApproval;
      const network = objectValue(request.permissions.network);
      const fileSystem = objectValue(request.permissions.fileSystem);
      const permissions = { ...(network && { network }), ...(fileSystem && { fileSystem }) };
      const decision = await decide(id, request.threadId, {
        kind: 'other',
        title: request.reason ?? 'Additional permissions',
        detail: JSON.stringify(permissions),
        raw: request,
      });
      const granted = decision === 'accept' || decision === 'acceptForSession';
      return {
        permissions: granted && this.interactions.isActive() ? permissions : {},
        scope: 'turn',
      };
    });
    client.onRequest('mcpServer/elicitation/request', async (params, id) => {
      const result = await this.ask(id, stringValue(objectValue(params)?.threadId), (signal) =>
        mcpElicitation(params, this.interactions, signal),
      );
      return { action: result.action, content: result.content ?? null, _meta: null };
    });
    client.onRequest('item/tool/requestUserInput', async (params, id) => {
      const { threadId, questions } = params as {
        threadId: string;
        questions: RequestedQuestion[];
      };
      return {
        answers: await this.ask(id, threadId, (signal) =>
          answerQuestions(this.interactions, questions, signal),
        ),
      };
    });
  }

  cancel(): void {
    if (!this.pending.size) return;
    this.interactions.cancelPending();
    for (const { controller } of [...this.pending.values()]) controller.abort();
  }

  // An agent works on its own thread and can outlive the turn that started it,
  // so what it is asking stays up when the main thread's turn ends.
  cancelThread(threadId: string | undefined): void {
    for (const prompt of [...this.pending.values()])
      if (prompt.threadId === threadId) prompt.controller.abort();
  }

  async ask<T>(
    id: JsonRpcId,
    threadId: string | undefined,
    request: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    this.pending.set(id, { threadId, controller });
    try {
      return await request(controller.signal);
    } finally {
      if (this.pending.get(id)?.controller === controller) this.pending.delete(id);
    }
  }
}
