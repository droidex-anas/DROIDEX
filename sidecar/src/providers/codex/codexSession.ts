// One `codex app-server` process per DROIDEX session, holding one thread. Turns
// run on that thread; model, effort and autonomy ride on each `turn/start`,
// which Codex applies to that turn and the ones after it.
import { realpathSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { NormalizedEvent } from '../../normalize.js';
import type { McpServerConfig, SdkMcpServer } from '@factory/droid-sdk/node';
import { CANVAS_MCP_SERVER_NAME } from '../../canvas/canvasMcpNames.js';
import {
  isRecord,
  type Autonomy,
  type BotToolRole,
  type BotToolSet,
  type DesignSystemRef,
  type SessionPurpose,
  type SessionSummary,
  type ProviderMention,
  type SkillInfo,
} from '@droidex/protocol';

import type { ProviderInteractions } from '../interactions.js';
import type {
  DelegatedTurnEnd,
  ProviderModelSettings,
  ProviderChildSession,
  CanSend,
  ProviderSession,
  SteerOutcome,
  UsageMetersListener,
} from '../session.js';
import {
  effectiveConfig,
  executionRuleFiles,
  givenServers,
  outsideServersOff,
  skillsOff,
  type AppServerClient,
  type CodexConfig,
} from './appServer.js';
import {
  answerWhileWorking,
  askedWhileWorking,
  BOT_THREAD_CONFIG,
  codexAutonomy,
  codexReviewer,
  codexSandboxPolicy,
  isBotRole,
  OpenPrompts,
  type AskForApproval,
  type LaunchRole,
  type SandboxPolicy,
} from './codexApprovals.js';
import { normalizeMcpServerName } from '../../automations/permissionPolicy.js';
import { botServers, botToolRole, botToolSetOf } from '../../bot/botMcpServer.js';
import { CodexCatalog } from './codexCatalog.js';
import { isCodexHarnessProcess } from './codexHarnessProcesses.js';
import { sessionGuidance } from '../../sessionGuidance.js';
import type { ProjectRole } from '../../projects/projectMcpPolicy.js';
import { CodexRateLimits } from './codexRateLimits.js';
import { canApproveWorkspaceEdits } from './codexEditPermissions.js';
import {
  CodexEventMapper,
  errorOf,
  MAPPED_NOTIFICATIONS,
  mcpServerStatus,
  turnOf,
  type CodexTurn,
} from './codexEvents.js';
import { CodexToolBridge } from './codexTools.js';
import { CodexChildThreads } from './codexChildThreads.js';
import { threadItem } from './codexItems.js';
import { isAutonomyHigher, SessionAutonomy } from '../sessionAutonomy.js';
import { CodexVoice } from './codexVoice.js';
import { buildCodexImageInputs, type TurnAttachment } from '../turnAttachments.js';
import {
  harnessCommand,
  reviewStartParams,
  TurnStream,
  turnInput,
  turnStartParams,
} from './codexTurn.js';

export interface CodexSessionInput {
  // DROIDEX's own identity for the session. Codex mints its thread id itself,
  // which the session carries separately as its resume handle.
  appSessionId: string;
  providerSessionId?: string;
  client: AppServerClient;
  cwd: string;
  title?: string;
  autonomy: Autonomy;
  sessionPurpose?: SessionPurpose;
  appDesignSystem?: DesignSystemRef;
  projectRole?: ProjectRole['role'];
  botTools?: BotToolSet;
  systemPromptAppend?: string;
  editableGuidance?: string;
  disableNativeMemory?: boolean;
  model: ProviderModelSettings;
  interactions: ProviderInteractions;
  inAppMcpServers?: SdkMcpServer[];
  /** The servers of Droid's settings this chat is given. */
  mcpServers?: McpServerConfig[];
  onUsage?: UsageMetersListener;
}

interface ThreadResponse {
  thread: { id: string };
  // The model the thread actually resolved to, which is what a reset goes back to.
  model: string;
  approvalPolicy?: unknown;
  approvalsReviewer?: unknown;
  sandbox?: unknown;
  cwd?: unknown;
}

function isSameFolder(reported: unknown, admitted: string): boolean {
  if (reported === admitted) return true;
  if (typeof reported !== 'string') return false;
  try {
    return realpathSync(reported) === realpathSync(admitted);
  } catch {
    return false;
  }
}

// Codex answers with the settings the thread actually runs under. A Bot thread
// whose config overrode any of them would act outside its role, and the
// workspace-write sandbox writes only the folder it reports, so that folder
// must be the admitted worktree.
function requireBotContainment(
  response: ThreadResponse,
  approvalPolicy: AskForApproval,
  sandbox: SandboxPolicy,
  cwd: string,
): void {
  if (
    response.approvalPolicy !== approvalPolicy ||
    response.approvalsReviewer !== 'user' ||
    !isDeepStrictEqual(response.sandbox, sandbox) ||
    !isSameFolder(response.cwd, cwd)
  )
    throw new Error(
      'Codex did not open this Bot chat in its folder with its approvals and sandbox, so it was stopped.',
    );
}

const STALE_TOOLS_NOTE =
  'This thread may have been started by an earlier DROIDEX. If a DROIDEX tool named above cannot be found, or answers that it is unknown, tell the user a new chat has the current DROIDEX tools.';

export class CodexSession implements ProviderSession {
  readonly provider = 'codex' as const;
  readonly providerSessionId: string;
  readonly closed: Promise<Error | undefined>;
  // Codex can hold a voice conversation on this thread; the client does the
  // audio and this only relays the handshake and the transcript.
  readonly voice: CodexVoice;

  private resolveClosed: (error?: Error) => void = () => undefined;
  private hasClosed = false;
  private closePromise?: Promise<void>;
  private readonly client: AppServerClient;
  private readonly mapper: CodexEventMapper;
  private readonly childThreads: CodexChildThreads;
  private readonly cwd: string;
  private readonly initialTitle: string | undefined;
  private readonly disableNativeMemory: boolean;
  private readonly guidance: string | undefined;
  private readonly editableGuidance: string | undefined;
  private readonly declaresCanvasTools: boolean;
  private readonly permissions: SessionAutonomy;
  private settingsChanges: Promise<void> = Promise.resolve();
  private model: ProviderModelSettings;
  private threadId?: string;
  private threadModel?: string;
  private startedCanvasTools?: SessionSummary['canvasTools'];
  private turnId?: string;
  private startingTurn?: TurnStream;
  private turn?: TurnStream;
  private turnAutonomy?: Autonomy;
  // Containment needs the id as soon as it arrives, even before the start reply.
  private turnStarted?: Promise<void>;
  private resolveTurnStarted?: () => void;
  // Stop pressed before `turn/start` answered: there is a turn to end but no id
  // to name it with yet.
  private pendingInterrupt = false;
  private interruption?: { turnId: string; interrupts: number };
  private failedTurnId?: string;
  private stoppedTurnId?: string;
  private readonly turnContainment = new Map<string, Promise<void>>();
  // A turn Codex started by itself, for a request spoken to a voice
  // conversation. It has no stream of its own, so its id is kept here: Stop has
  // to reach it, and its completion must not settle a turn the user typed.
  private delegatedTurnId?: string;
  // Handoffs expose no bound policy. Keep the highest possible binding across
  // settings acknowledgements and turn completions until this runtime closes.
  private delegatedAutonomyCeiling?: Autonomy;
  // The chat asked for the model's own effort, which the thread has to be told
  // explicitly; an omitted effort would leave the previous one in place.
  private effortCleared = false;
  private readonly prompts: OpenPrompts;
  private readonly tools: CodexToolBridge;
  private readonly role?: LaunchRole;
  private readonly botTools?: BotToolSet;
  private readonly mcpServers: readonly McpServerConfig[];
  private readonly backgroundListeners = new Set<(event: NormalizedEvent) => void>();
  private readonly heldBackgroundEvents: NormalizedEvent[] = [];
  private readonly delegatedListeners = new Set<
    (running: boolean, end?: DelegatedTurnEnd) => void
  >();
  // Steers waiting to send or held by the running turn, until Codex reports
  // delivery or the turn ends without them.
  private readonly steers = new Map<string, (delivered: SteerOutcome) => void>();
  // Echoes wait for queued output and acknowledge in send order, even after
  // turn completion releases this.turn.
  private readonly steerEchoes = new Map<
    (delivered: SteerOutcome) => void,
    SteerOutcome | undefined
  >();
  private steerTail: Promise<void> = Promise.resolve();
  private catalog?: CodexCatalog;
  readonly usage: CodexRateLimits;

  constructor(input: CodexSessionInput) {
    this.providerSessionId = input.providerSessionId ?? input.appSessionId;
    this.closed = new Promise((resolve) => {
      this.resolveClosed = (error) => {
        this.hasClosed = true;
        resolve(error);
      };
    });
    this.client = input.client;
    this.usage = new CodexRateLimits(this.client, input.onUsage);
    this.cwd = input.cwd;
    this.role = botToolRole(input.botTools) ?? input.projectRole;
    this.botTools = input.botTools;
    this.mcpServers = input.mcpServers ?? [];
    const trimmedTitle = input.title?.trim();
    this.initialTitle = trimmedTitle && trimmedTitle.length > 0 ? trimmedTitle : undefined;
    this.disableNativeMemory = input.disableNativeMemory === true;
    this.guidance = sessionGuidance(
      input.sessionPurpose,
      input.appDesignSystem,
      input.projectRole,
      input.systemPromptAppend,
    );
    this.editableGuidance = input.editableGuidance;
    this.declaresCanvasTools = (input.inAppMcpServers ?? []).some(
      (server) => server.name === CANVAS_MCP_SERVER_NAME,
    );
    this.permissions = new SessionAutonomy(input.autonomy, {
      write: () => {
        const stopping = this.stopUnenforceableTurns();
        // The queued writer reports failure even if another settings write delays it.
        void stopping.catch(() => undefined);
        return this.changeThreadSettings(async () => {
          await stopping;
          await this.stopUnenforceableTurns();
          const autonomy = this.permissions.latestAutonomy;
          await this.applyThreadSettings(autonomy);
          await this.stopUnenforceableTurns();
          return autonomy;
        });
      },
      isApplied: () => true,
      isUnsafe: () => isAutonomyHigher(this.permissions.inForce, this.permissions.latestAutonomy),
      interrupt: () => this.stopUnenforceableTurns(),
      close: () => this.close(),
      requireOpen: () => {
        if (this.hasClosed) throw new Error('This Codex session is closed.');
      },
    });
    this.model = input.model;
    this.mapper = new CodexEventMapper(input.appSessionId, input.model);
    this.childThreads = new CodexChildThreads(
      input.appSessionId,
      input.model,
      this.usage,
      () => this.threadId,
    );
    this.voice = new CodexVoice(
      this.client,
      () => this.threadId,
      async () => {
        await this.changeThreadSettings(() => this.applyThreadSettings());
        while (!this.permissions.isApplied) await this.permissions.synchronize();
        this.permissions.requireOpen();
      },
    );
    this.prompts = new OpenPrompts(input.appSessionId, input.interactions, isBotRole(this.role));
    this.tools = new CodexToolBridge(input.inAppMcpServers ?? [], {
      appSessionId: input.appSessionId,
      interactions: input.interactions,
      threadId: () => this.threadId,
      turnId: () => this.askingTurnId(),
      isLive: () => !this.hasClosed && input.interactions.isActive(),
      prompts: this.prompts,
    });
    // Registered before `initialize`, so nothing the server sends can arrive
    // before its handler exists. The transport refuses unregistered requests
    // such as the legacy exec and patch callbacks with method-not-found.
    // `serverRequest/resolved` is not one of them: Codex sends it for the
    // requests this client itself just answered, so acting on it would cancel
    // live cards. It only matters when a second client shares the thread.
    this.registerHandlers(input.interactions);
  }

  // Codex owns its thread ids, so this is the handle a restart resumes from.
  get resumeId(): string | undefined {
    return this.threadId;
  }

  get canvasTools(): SessionSummary['canvasTools'] {
    return this.startedCanvasTools;
  }

  get isClosed(): boolean {
    return this.hasClosed;
  }

  get autonomy(): Autonomy {
    return this.permissions.selection;
  }

  get process(): { pid: number; isAlive(): boolean } | undefined {
    const pid = this.client.pid;
    if (pid === undefined) return undefined;
    return { pid, isAlive: () => this.client.isAlive() };
  }

  isHarnessProcess(command: string): boolean {
    return isCodexHarnessProcess(command);
  }

  // Codex keeps the tools a thread declared at start. A Bot thread declares its
  // role's tools, then at most the servers beside them, and is opened only
  // while its role's are exactly the set it launched with: a thread that froze
  // other tools would call ones DROIDEX no longer serves.
  private requireBotTools(role: BotToolRole): void {
    const [own, ...others] = this.tools.declarations;
    if (
      botToolSetOf(role, own) !== this.botTools ||
      others.some(({ name }) => !botServers(role).includes(normalizeMcpServerName(name)))
    )
      throw new Error(
        `This Bot ${role} chat would declare tools other than the ones it launched with, so it was not opened.`,
      );
  }

  // Codex runs a command its execution rules allow outside the sandbox without
  // asking, and no thread setting turns the rules off, so a Bot chat opens only
  // where none would load.
  private async requireNoExecutionRules(): Promise<void> {
    const rules = await executionRuleFiles(this.client, this.cwd);
    if (rules.length)
      throw new Error(
        `This Bot chat was not opened: Codex would run the commands its rules allow outside the sandbox without asking. Rules: ${rules.join(', ')}`,
      );
  }

  // Opens the session's thread: a new one, or the stored one it is resuming.
  // A thread Codex cannot load is a visible failure; starting a fresh thread
  // under the same identity would silently lose the conversation.
  // Typed turns carry settings on turn/start; voice applies them before
  // connecting, so opening needs no extra settings acknowledgement.
  async open(resumeId?: string, modelId = this.model.modelId): Promise<void> {
    const botRole = isBotRole(this.role) ? this.role : undefined;
    if (botRole) {
      this.requireBotTools(botRole);
      await this.requireNoExecutionRules();
    }
    const contained = this.role === 'rescue' || botRole !== undefined;
    const config = await effectiveConfig(this.client, this.cwd);
    // A contained session must not open with servers it could not see to turn off.
    if (!config && contained)
      throw new Error('Codex could not read its config here, so the session was not started.');
    const developerInstructions = this.developerInstructions(config, resumeId !== undefined);
    const { approvalPolicy, sandbox } = codexAutonomy(this.autonomy, this.role);
    // Given again on resume too: Codex applies config overrides per load.
    const threadConfig = {
      ...outsideServersOff(config, contained, this.cwd).config,
      ...givenServers(config, this.mcpServers),
      ...skillsOff(this.cwd),
      ...(botRole ? BOT_THREAD_CONFIG : {}),
    };
    const settings = {
      cwd: this.cwd,
      approvalPolicy,
      ...codexReviewer(this.role),
      sandbox,
      ...(Object.keys(threadConfig).length ? { config: threadConfig } : {}),
      // Given again on resume: Codex keeps the tools with the thread but not
      // this override, so a resumed chat would lose it at compaction.
      ...(developerInstructions ? { developerInstructions } : {}),
      serviceTier: this.model.fastMode ? 'priority' : 'default',
      ...(modelId ? { model: modelId } : {}),
    };
    const response = await (resumeId
      ? this.client.request<ThreadResponse>('thread/resume', {
          threadId: resumeId,
          // The stored transcript is DROIDEX's scrollback; Codex only has to
          // reload the thread's own history for the model.
          excludeTurns: true,
          ...settings,
        })
      : this.client.request<ThreadResponse>('thread/start', {
          ...settings,
          ...(this.tools.declarations.length ? { dynamicTools: this.tools.declarations } : {}),
        }));
    this.threadId = response.thread.id;
    this.threadModel = response.model;
    if (botRole)
      requireBotContainment(
        response,
        approvalPolicy,
        codexSandboxPolicy(sandbox, botRole),
        this.cwd,
      );
    if (!resumeId) {
      this.startedCanvasTools = this.declaresCanvasTools ? 'v2' : 'none';
      if (this.initialTitle) {
        void this.rename(this.initialTitle).catch(() => undefined);
      }
    }
    if (this.disableNativeMemory) {
      void this.client
        .request('thread/memoryMode/set', { threadId: this.threadId, mode: 'disabled' })
        .catch(() => undefined);
    }
    this.publishModel();
    this.catalog ??= new CodexCatalog(this.client, [this.cwd]);
    // Never awaited: the limits only add detail to a later refusal.
    void this.usage.read().catch(() => undefined);
  }

  // Codex takes developerInstructions in place of the configured ones, so the
  // user's own developer_instructions for this folder go first.
  private developerInstructions(
    config: CodexConfig | undefined,
    resuming: boolean,
  ): string | undefined {
    // Codex keeps the tools a thread started with, so a thread an earlier
    // DROIDEX started can lack tools named here or list ones it no longer answers.
    const staleTools = resuming && this.tools.declarations.length ? STALE_TOOLS_NOTE : undefined;
    const note = [this.guidance, staleTools].filter(Boolean).join('\n\n');
    if (!note) return undefined;
    return [config?.developer_instructions, note].filter(Boolean).join('\n\n');
  }

  async rename(title: string): Promise<void> {
    if (!this.threadId || this.hasClosed) return;
    await this.client.request('thread/name/set', { threadId: this.threadId, name: title });
  }

  catalogItems(): Promise<SkillInfo[]> {
    return this.requireCatalog().catalogItems();
  }

  onCatalogUpdated(listener: (items: SkillInfo[]) => void): () => void {
    return this.requireCatalog().onUpdated(listener);
  }

  private requireCatalog(): CodexCatalog {
    if (!this.catalog) throw new Error('This Codex session is not open.');
    return this.catalog;
  }

  async *stream(
    prompt: string,
    mentions?: ProviderMention[],
    autoFix = false,
    canSend?: CanSend,
    attachments?: readonly TurnAttachment[],
  ): AsyncGenerator<NormalizedEvent, void, undefined> {
    if (this.startingTurn || this.turn)
      throw new Error('This Codex session is already running a turn.');
    const threadId = this.threadId;
    if (!threadId) throw new Error('This Codex session has no thread to run a turn on.');
    const turn = new TurnStream();
    this.startingTurn = turn;
    this.pendingInterrupt = false;
    try {
      try {
        await this.settingsChanges;
        while (!this.permissions.isApplied) await this.permissions.synchronize();
      } catch (error) {
        if (canSend && !canSend()) return;
        throw error;
      }
      if (canSend && !canSend()) return;
      if (this.hasClosed) throw new Error('This Codex session is closed.');
      // A spoken request may have taken the thread during the settings writes.
      if (this.delegatedTurnId)
        throw new Error(
          'This Codex session is working on a spoken request; it has to finish first.',
        );
      this.startingTurn = undefined;
      this.mapper.beginTurn();
      this.turn = turn;
      this.interruption = undefined;
      this.failedTurnId = undefined;
      // An Auto-fix turn asks for non-trusted commands even under Full access, so
      // a lower level holds in it at once, as it does at low.
      const autonomy = this.autonomy;
      this.turnAutonomy = autoFix && autonomy !== 'off' ? 'low' : autonomy;
      this.turnStarted = new Promise<void>((resolve) => {
        this.resolveTurnStarted = resolve;
      });
      const { notices: attachmentNotices } = buildCodexImageInputs(attachments);
      for (const attNotice of attachmentNotices) yield this.mapper.statusEvent(attNotice);
      const startedTurnId = await this.startTurn(
        threadId,
        prompt,
        mentions,
        { autonomy, autoFix },
        attachments,
      );
      // Process death retains the stream's original failure and echoed deliveries.
      if (this.isClosed) yield* turn.drain();
      this.permissions.requireOpen();
      // A fast turn can settle on its notifications before its start answers;
      // re-adopting its id here would resurrect it as a stale turn.
      if (startedTurnId && this.turn === turn) this.adoptTurn(startedTurnId);
      yield* turn.drain();
    } finally {
      turn.discard();
      // Settlement may already have let go, and a later turn may already own
      // these; only the turn that set them takes them away.
      if (this.startingTurn === turn) {
        this.startingTurn = undefined;
        this.pendingInterrupt = false;
      } else if (this.turn === turn) {
        this.pendingInterrupt = false;
        this.prompts.cancelThread(this.threadId);
        this.dropSteers();
        this.turn = undefined;
        this.turnId = undefined;
        this.turnAutonomy = undefined;
        this.releaseTurnStart();
      }
    }
  }

  // Codex resolves no slash text itself; the two commands with a real
  // app-server operation route there instead of reaching the model. A
  // compaction answers no turn of its own: its `turn/started` notification is
  // what adopts the turn it opens, so only the other starts answer a turn id.
  private async startTurn(
    threadId: string,
    prompt: string,
    mentions: ProviderMention[] | undefined,
    access: { autonomy: Autonomy; autoFix: boolean },
    attachments?: readonly TurnAttachment[],
  ): Promise<string | undefined> {
    const command = attachments?.length ? undefined : harnessCommand(prompt);
    if (command?.kind === 'compact') {
      await this.client.request('thread/compact/start', { threadId });
      return undefined;
    }
    const started =
      command?.kind === 'review'
        ? await this.client.request<{ turn: CodexTurn }>(
            'review/start',
            reviewStartParams(threadId, command.instructions),
          )
        : await this.client.request<{ turn: CodexTurn }>(
            'turn/start',
            turnStartParams(
              threadId,
              prompt,
              mentions,
              {
                ...access,
                role: this.role,
                model: this.model,
                ...(this.threadModel ? { threadModel: this.threadModel } : {}),
                editableGuidance: this.editableGuidance,
              },
              attachments,
            ),
          );
    return started.turn.id;
  }

  setAutonomy(autonomy: Autonomy): Promise<void> {
    return this.permissions.set(autonomy);
  }

  private async stopUnenforceableTurns(): Promise<void> {
    if (this.turnStarted) await this.turnStarted;
    this.permissions.requireOpen();
    if (this.turnId) await this.stopUnenforceableTurn(this.turnId, this.turnAutonomy);
    if (this.delegatedTurnId)
      await this.stopUnenforceableTurn(this.delegatedTurnId, this.delegatedAutonomyCeiling);
  }

  private async stopUnenforceableTurn(
    turnId: string,
    runningAutonomy: Autonomy | undefined,
  ): Promise<void> {
    this.permissions.requireOpen();
    const stopping = this.turnContainment.get(turnId);
    if (stopping) return stopping;
    // A typed start can steer into a handoff whose native policy is not reported.
    const ceiling = this.delegatedAutonomyCeiling;
    if (
      ceiling !== undefined &&
      (runningAutonomy === undefined || isAutonomyHigher(ceiling, runningAutonomy))
    )
      runningAutonomy = ceiling;
    const latest = this.permissions.latestAutonomy;
    const runningPolicy =
      runningAutonomy === undefined ? undefined : codexAutonomy(runningAutonomy, this.role);
    const latestPolicy = codexAutonomy(latest, this.role);
    if (
      turnId === this.stoppedTurnId ||
      runningAutonomy === undefined ||
      runningPolicy === undefined ||
      !isAutonomyHigher(runningAutonomy, latest) ||
      runningPolicy.approvalPolicy === 'untrusted' ||
      (runningPolicy.approvalPolicy === latestPolicy.approvalPolicy &&
        runningPolicy.sandbox === latestPolicy.sandbox)
    )
      return;
    // Thread settings cannot revoke a turn whose tools bypass host callbacks.
    try {
      this.prompts.cancelThread(this.threadId);
      this.deliver([
        this.mapper.statusEvent(
          `Stopped the turn to apply ${latest}: Codex keeps a turn's permissions until it ends`,
        ),
      ]);
      const stopping = this.interruptTurn(turnId);
      this.turnContainment.set(turnId, stopping);
      await stopping;
      this.permissions.requireOpen();
    } catch (error) {
      await this.close();
      throw error;
    } finally {
      this.turnContainment.delete(turnId);
    }
  }

  setModel(settings: ProviderModelSettings): Promise<void> {
    return this.changeThreadSettings(async () => {
      // An omitted field keeps its value; only what the caller named changes.
      // A cleared effort leaves `turn/start` to the model's own.
      const model = { ...this.model };
      const previousEffortCleared = this.effortCleared;
      if (settings.modelId !== undefined) model.modelId = settings.modelId;
      if (settings.reasoningEffort === null) {
        delete model.reasoningEffort;
        // Omitting it would leave the thread on the effort it already had, so
        // the reset has to be said out loud the next time settings are applied.
        this.effortCleared = true;
      } else if (settings.reasoningEffort) {
        model.reasoningEffort = settings.reasoningEffort;
        this.effortCleared = false;
      }
      if (settings.fastMode !== undefined) model.fastMode = settings.fastMode;
      const previous = this.model;
      this.model = model;
      this.publishModel();
      try {
        // Not swallowed: a turn Codex starts for a spoken request runs on what
        // the thread has, so a rejected write means the selection the chat shows
        // is not the one that would run.
        await this.applyThreadSettings();
      } catch (error) {
        this.model = previous;
        this.effortCleared = previousEffortCleared;
        this.publishModel();
        throw error;
      }
    });
  }

  private publishModel(): void {
    const model = { ...this.model, modelId: this.model.modelId ?? this.threadModel };
    this.mapper.setModel(model);
    this.childThreads.setModel(model);
  }

  private changeThreadSettings<T>(change: () => Promise<T>): Promise<T> {
    // Every write carries full settings, so it must read state only after the
    // preceding mutation has either committed or rolled back.
    const applied = this.settingsChanges.then(change);
    this.settingsChanges = applied.then(
      () => undefined,
      () => undefined,
    );
    return applied;
  }

  // The chat's settings on the thread itself. A typed turn carries these on
  // its own `turn/start`, so this is what decides how a turn Codex starts by
  // itself, for a spoken request, runs: which model, at which effort, whether
  // it stops to ask, and what it is allowed to touch. The policy and the
  // sandbox travel together, the way `turn/start` sends them, because half an
  // autonomy level is worse than none: an unsandboxed turn that never asks, or
  // a sandboxed one that cannot ask for the escalation it needs.
  private async applyThreadSettings(autonomy = this.autonomy): Promise<void> {
    const threadId = this.threadId;
    if (!threadId) throw new Error('This Codex session has no thread to apply settings to.');
    const { reasoningEffort } = this.model;
    // A cleared pin means the thread's own model, which is what the mapper and
    // `turn/start` already read it as. Omitting it would leave the thread on
    // the model the chat no longer names.
    const model = this.model.modelId ?? this.threadModel;
    // `null` is how the thread is told to go back to the model's own effort;
    // leaving the field out keeps whatever it had.
    const effort = reasoningEffort ?? (this.effortCleared ? null : undefined);
    this.permissions.requireOpen();
    const { approvalPolicy, sandbox } = codexAutonomy(autonomy, this.role);
    // A failed hang-up leaves Codex holding the conversation, so once voice has
    // started, every escalation can still reach a handoff.
    if (this.voice.isLive() || this.delegatedAutonomyCeiling !== undefined) {
      this.delegatedAutonomyCeiling ??= this.permissions.inForce;
      if (isAutonomyHigher(autonomy, this.delegatedAutonomyCeiling))
        this.delegatedAutonomyCeiling = autonomy;
    }
    await this.client.request('thread/settings/update', {
      threadId,
      approvalPolicy,
      ...codexReviewer(this.role),
      sandboxPolicy: codexSandboxPolicy(sandbox, this.role),
      ...(model ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
    });
    this.permissions.requireOpen();
    this.permissions.confirm(autonomy);
  }

  // Codex hands the prompt to the running turn at its next model request,
  // after the tool calls already in flight, and echoes it then as a user
  // message carrying the client id it was sent with. The turn id is the
  // server's own precondition, so a steer aimed at a turn that has already
  // settled is refused rather than applied to whatever runs now. A steer keeps
  // the turn's id, so Stop still reaches the same turn.
  steer(
    text: string,
    mentions: ProviderMention[] | undefined,
    steerId: string,
    attachments?: readonly TurnAttachment[],
  ): Promise<SteerOutcome> {
    // Harness commands steer nowhere: Codex would echo their text without
    // running them. Refusing queues them behind the turn, where stream()
    // routes them to their operation once it ends.
    if (harnessCommand(text)) return Promise.resolve(false);
    const threadId = this.threadId;
    // A turn started for a spoken request takes a typed prompt the same way.
    const turnId = this.turn ? this.turnId : this.delegatedTurnId;
    if (
      !threadId ||
      !turnId ||
      this.hasClosed ||
      this.pendingInterrupt ||
      turnId === this.interruption?.turnId ||
      turnId === this.failedTurnId
    )
      return Promise.resolve(false);
    const clientUserMessageId = steerId;
    const delivered = new Promise<SteerOutcome>((resolve) => {
      this.steers.set(clientUserMessageId, resolve);
    });
    this.steerTail = this.steerTail.then(async () => {
      if (!this.steers.has(clientUserMessageId)) return;
      // A Stop can arrive while this steer waits. A sent steer can still be
      // delivered before the turn ends, but an unsent one stays withdrawn.
      if (turnId === this.interruption?.turnId) {
        this.settleSteer(clientUserMessageId, false);
        return;
      }
      try {
        // Delivery can beat the reply. Report it at once, but wait for both
        // before sending the next steer, even if the turn ends meanwhile.
        await this.client.request('turn/steer', {
          threadId,
          expectedTurnId: turnId,
          clientUserMessageId,
          input: turnInput(text, mentions, attachments),
        });
        await delivered;
      } catch {
        this.settleSteer(clientUserMessageId, false);
      }
    });
    return delivered;
  }

  private settleSteer(clientUserMessageId: string, delivered: SteerOutcome): void {
    this.steers.get(clientUserMessageId)?.(delivered);
    this.steers.delete(clientUserMessageId);
  }

  // A turn that ends, however it ends, drops the steers it never delivered.
  private dropSteers(): void {
    for (const clientUserMessageId of this.steers.keys())
      this.settleSteer(clientUserMessageId, false);
    // A reply Codex never sends would otherwise hold back every later steer.
    this.steerTail = Promise.resolve();
  }

  private settleSteerEchoes(delivered: SteerOutcome): void {
    for (const [resolve, ready] of this.steerEchoes) resolve(ready ?? delivered);
    this.steerEchoes.clear();
  }

  async interrupt(): Promise<void> {
    if (!this.threadId) return;
    this.prompts.cancelThread(this.threadId);
    // Stop reaches a delegated turn by its own id: it is running on this
    // thread, and the user can see its work in the chat.
    if (!this.turn) {
      const delegated = this.delegatedTurnId;
      if (delegated) await this.interruptTurn(delegated);
      else if (this.startingTurn) this.pendingInterrupt = true;
      return;
    }
    // A stale pair would end a turn that already settled, or none at all.
    if (!this.turnId) {
      this.pendingInterrupt = true;
      return;
    }
    await this.interruptTurn(this.turnId);
  }

  private async interruptTurn(turnId: string): Promise<void> {
    if (this.interruption?.turnId !== turnId) this.interruption = { turnId, interrupts: 0 };
    const interruption = this.interruption;
    // Pending and accepted Stops both block the turn; only a refusal releases its own claim.
    interruption.interrupts += 1;
    try {
      await this.client.request('turn/interrupt', { threadId: this.threadId, turnId });
      this.stoppedTurnId = turnId;
    } catch (error) {
      interruption.interrupts -= 1;
      if (this.interruption === interruption && interruption.interrupts === 0)
        this.interruption = undefined;
      throw error;
    }
  }

  close(): Promise<void> {
    this.permissions.stop();
    this.resolveClosed();
    this.childThreads.close();
    this.heldBackgroundEvents.length = 0;
    this.releaseTurnStart();
    this.turn?.discard();
    this.dropSteers();
    this.settleSteerEchoes('unconfirmed');
    this.prompts.cancel();
    this.catalog?.close();
    return (this.closePromise ??= this.client.close());
  }

  // Every notification is read through a guard: a payload this build does not
  // recognize must not throw out of the transport's stdout listener, and one
  // belonging to a child uses that child's mapper and never adopts the parent turn.
  private onThreadNotification(method: string, handler: (params: unknown) => void): void {
    this.client.onNotification(method, (params) => {
      if (this.hasClosed) return;
      const childEvents = this.childThreads.map(method, params);
      if (childEvents) {
        this.deliver(childEvents);
        return;
      }
      if (this.isForAnotherThread(params)) return;
      handler(params);
    });
  }

  private isForAnotherThread(params: unknown): boolean {
    if (!this.threadId || !isRecord(params)) return false;
    const { threadId } = params as { threadId?: unknown };
    return typeof threadId === 'string' && threadId !== this.threadId;
  }

  onDelegatedTurn(listener: (running: boolean, end?: DelegatedTurnEnd) => void): () => void {
    this.delegatedListeners.add(listener);
    return () => {
      this.delegatedListeners.delete(listener);
    };
  }

  // Announced only when the answer changes, so a repeated notification does
  // not settle the same turn twice.
  private setDelegatedTurn(turnId: string | undefined, end?: DelegatedTurnEnd): void {
    const was = this.delegatedTurnId !== undefined;
    const isNewTurn = turnId !== this.delegatedTurnId;
    this.delegatedTurnId = turnId;
    if (!this.turn && turnId) {
      if (turnId !== this.interruption?.turnId) this.interruption = undefined;
      if (turnId !== this.failedTurnId) this.failedTurnId = undefined;
    }
    if (turnId && isNewTurn) {
      void this.stopUnenforceableTurns().catch((error: unknown) => {
        this.deliver([this.mapper.errorEvent(error)]);
      });
    }
    const running = turnId !== undefined;
    if (running === was) return;
    for (const listener of this.delegatedListeners) listener(running, end);
  }

  onBackgroundEvent(listener: (event: NormalizedEvent) => void): () => void {
    this.backgroundListeners.add(listener);
    for (const event of this.heldBackgroundEvents.splice(0)) listener(event);
    this.deliver(this.childThreads.start());
    return () => {
      this.backgroundListeners.delete(listener);
    };
  }

  restoreChildren(children: readonly ProviderChildSession[]): void {
    if (this.hasClosed) return;
    // The parent thread is never its own agent; skip such a record instead of failing the resume.
    const agents = children.filter((child) => child.providerSessionId !== this.threadId);
    this.childThreads.restore(this.client, agents, (events) => {
      this.deliver(events);
    });
  }

  private deliver(events: NormalizedEvent[]): void {
    for (const event of this.childThreads.observe(events)) {
      // A turn Codex starts by itself — a spoken request delegated from a voice
      // conversation — has no stream waiting on it, so its work reaches the
      // chat the same way a child session's does.
      // MCP status belongs to the session and must survive a rejected turn start.
      if (event.childSession || event.childOwner || event.failedMcpServers || !this.turn) {
        if (this.backgroundListeners.size === 0) this.heldBackgroundEvents.push(event);
        for (const listener of this.backgroundListeners) listener(event);
      } else this.turn.push([event]);
    }
  }

  /** The turn that may still ask the user something: not one stopped or failed. */
  private askingTurnId(): string | undefined {
    const turnId = this.turnId ?? this.delegatedTurnId;
    if (
      this.pendingInterrupt ||
      turnId === this.interruption?.turnId ||
      turnId === this.failedTurnId
    )
      return undefined;
    return turnId;
  }

  private registerHandlers(interactions: ProviderInteractions): void {
    this.client.onRequest('item/tool/call', (params, id) => this.tools.call(id, params));
    this.client.onNotification('thread/started', (params) => {
      if (this.hasClosed) return;
      this.deliver([
        ...this.mapper.childThreadStarted(params, this.threadId),
        ...this.childThreads.started(params),
      ]);
    });
    for (const method of MAPPED_NOTIFICATIONS) {
      this.onThreadNotification(method, (params) => {
        if (method === 'item/started') this.settleDeliveredSteer(params);
        // Typed and steered root prompts are already owned by the timeline.
        if (
          method === 'item/completed' &&
          isRecord(params) &&
          threadItem(params).type === 'userMessage'
        )
          return;
        const activeTurnId = this.turn ? this.turnId : this.delegatedTurnId;
        this.deliver(this.mapper.map(method, params, activeTurnId));
        if (method !== 'item/completed' || !this.askingTurnId()) return;
        const asked = askedWhileWorking(threadItem(params));
        if (asked)
          interactions.askWhileWorking?.(asked.questions, {
            toolUseId: asked.id,
            answerMessage: answerWhileWorking,
          });
      });
    }
    this.client.onNotification('skills/changed', () => {
      this.catalog?.refreshSkills();
    });
    // The account's, so it names no thread.
    this.client.onNotification('account/rateLimits/updated', (params) => {
      this.usage.update(params);
    });
    this.onThreadNotification('mcpServer/startupStatus/updated', (params) => {
      const update = mcpServerStatus(params);
      if (update) this.deliver(this.mapper.mcpStatusEvents(update));
    });
    this.onThreadNotification('turn/started', (params) => {
      const turn = turnOf(params, this.usage);
      if (!turn) return;
      // A typed turn owns this only while it is still waiting to be told its
      // id. Once it has one, a different id belongs to a turn Codex started
      // for itself, however close behind the typed one it arrives.
      if (this.turn && this.turnId === undefined) this.adoptTurn(turn.id);
      else if (turn.id !== this.turnId) this.setDelegatedTurn(turn.id);
    });
    this.onThreadNotification('turn/completed', (params) => {
      const turn = turnOf(params, this.usage);
      if (!turn) return;
      if (turn.id === this.delegatedTurnId) {
        // An active typed stream owns steering even when a delegated turn ends.
        if (!this.turn) this.dropSteers();
        this.setDelegatedTurn(undefined, delegatedTurnEnd(turn));
        // Same as settle() does for a typed turn: an approval nobody can
        // answer any more leaves the screen with the turn that asked.
        this.prompts.cancelThread(this.threadId);
        return;
      }
      this.settle(turn);
    });
    this.onThreadNotification('error', (params) => {
      const failure = errorOf(params, this.usage);
      if (!failure) return;
      // Through deliver(), so a turn Codex started for a spoken request
      // reports its failures in the chat too rather than stopping silently.
      this.deliver([this.mapper.errorEvent(failure.error)]);
      // A retrying error is a hiccup the turn recovers from on its own.
      if (failure.willRetry) return;
      const activeTurnId = this.turn ? this.turnId : this.delegatedTurnId;
      if (isRecord(params) && typeof params.turnId === 'string' && params.turnId !== activeTurnId)
        return;
      // Resetting the queue must not let another steer reuse the failed turn.
      this.failedTurnId = activeTurnId;
      this.dropSteers();
      this.turn?.fail(failure.error);
    });
    this.client.onClose((error, cleanExit) => {
      this.childThreads.close();
      this.heldBackgroundEvents.length = 0;
      this.catalog?.close();
      this.releaseTurnStart();
      // Not announced: the close path owns what happens to the queue, and a
      // settlement here would start the next prompt on a client that is gone.
      this.delegatedTurnId = undefined;
      this.dropSteers();
      // Codex already echoed these; process death must not resend them on resume.
      this.settleSteerEchoes(true);
      // A turn still in flight when the process goes away has failed, however
      // the process ended; an idle chat only records a death that was abnormal.
      this.turn?.fail(error);
      this.prompts.cancel();
      this.resolveClosed(cleanExit ? undefined : error);
    });
    this.prompts.register(
      this.client,
      (itemId) => this.mapper.toolDetail(itemId),
      (approval) => {
        const request = approval.raw;
        const turnId = this.turnId ?? this.delegatedTurnId;
        if (
          this.hasClosed ||
          approval.kind === 'other' ||
          turnId === undefined ||
          this.interruption?.turnId === turnId ||
          request.threadId !== this.threadId ||
          request.turnId !== turnId
        )
          return false;
        // A Bot session's escalations are decided, never accepted on its autonomy.
        if (isBotRole(this.role)) return false;
        if (this.autonomy === 'high' || this.autonomy === 'bypass') return true;
        // Auto still asks for command escalations; only verified workspace
        // edits can bypass an approval without Full access.
        return (
          (this.autonomy === 'low' || this.autonomy === 'medium') &&
          (approval.kind === 'edit' || approval.kind === 'create') &&
          (!('grantRoot' in request) || request.grantRoot == null) &&
          canApproveWorkspaceEdits(this.cwd, this.mapper.fileChanges(request.itemId))
        );
      },
    );
    // Codex can ask for things this build has no card for. They are refused at
    // the transport, and the chat says so: a silent refusal reads as the turn
    // stopping for no reason.
    this.client.onUnsupportedRequest((method, params) => {
      if (this.isForAnotherThread(params)) return;
      this.deliver([
        this.mapper.errorEvent(
          new Error(`Codex asked for ${method}, which DROIDEX cannot answer yet. It was refused.`),
        ),
      ]);
    });
  }

  // The turn's id arrives either on `turn/started` or with the `turn/start`
  // response, whichever lands first; a Stop that beat both goes out now.
  private adoptTurn(turnId: string): void {
    const isNewTurn = turnId !== this.turnId;
    this.turnId = turnId;
    this.releaseTurnStart();
    if (isNewTurn && this.delegatedAutonomyCeiling !== undefined) {
      void this.stopUnenforceableTurns().catch((error: unknown) => {
        this.deliver([this.mapper.errorEvent(error)]);
      });
    }
    if (!this.pendingInterrupt) return;
    this.pendingInterrupt = false;
    // Nobody is waiting on this one, so a refused stop is reported in the turn
    // it belongs to — never in whichever turn happens to be open by then.
    const turn = this.turn;
    void this.interruptTurn(turnId).catch((error: unknown) => {
      if (this.turn === turn) turn?.push([this.mapper.errorEvent(error)]);
    });
  }

  private releaseTurnStart(): void {
    this.resolveTurnStarted?.();
    this.resolveTurnStarted = undefined;
    this.turnStarted = undefined;
  }

  private settleDeliveredSteer(params: unknown): void {
    if (!isRecord(params) || !isRecord(params.item)) return;
    const { type, clientId } = params.item;
    if (type !== 'userMessage' || typeof clientId !== 'string') return;
    const resolve = this.steers.get(clientId);
    if (!resolve) return;
    // The echo survives turn settlement, but its row must follow queued output.
    this.steers.delete(clientId);
    const settle = (delivered: SteerOutcome) => {
      if (!this.steerEchoes.has(resolve)) return;
      this.steerEchoes.set(resolve, delivered);
      for (const [acknowledge, ready] of this.steerEchoes) {
        if (ready === undefined) break;
        this.steerEchoes.delete(acknowledge);
        acknowledge(ready);
      }
    };
    this.steerEchoes.set(resolve, undefined);
    if (this.turn) this.turn.push([settle]);
    else settle(true);
  }

  private settle(turn: CodexTurn): void {
    this.prompts.cancelThread(this.threadId);
    this.dropSteers();
    if (turn.status === 'failed') this.turn?.fail(turnFailure(turn));
    else {
      // An interrupted turn settles quietly; the user asked for it.
      if (turn.status === 'completed') this.turn?.push([{ done: true }]);
      this.turn?.finish();
    }
    // The stream is over, and its generator clears these when it unwinds a
    // tick later. Letting go now is what tells a `turn/started` arriving in
    // this same batch that the turn it announces is Codex's own.
    this.turn = undefined;
    this.turnId = undefined;
    this.turnAutonomy = undefined;
    this.releaseTurnStart();
  }
}

// Read the way settle() reads a typed turn.
function delegatedTurnEnd(turn: CodexTurn): DelegatedTurnEnd {
  if (turn.status === 'failed') return { status: 'failed', error: turnFailure(turn) };
  return { status: turn.status === 'completed' && !turn.error ? 'completed' : 'interrupted' };
}

function turnFailure(turn: CodexTurn): Error {
  return turn.error ?? new Error('Codex ended the turn with an error.');
}
