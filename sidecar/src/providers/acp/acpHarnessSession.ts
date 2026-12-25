import type {
  InitializeResponse,
  NewSessionResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionResponse,
  SessionConfigOption,
  SessionModeState,
  SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import type { Autonomy, SessionInteractionMode } from '@droidex/protocol';
import type { NormalizedEvent } from '../../normalize.js';
import { designSystemAppGuidance } from '../../sessionGuidance.js';
import { mcpElicitation } from '../mcpElicitation.js';
import type { ProviderModelSettings } from '../session.js';
import {
  acceptHarness,
  createHarnessClient,
  explainFailedStart,
  harnessError,
  harnessVersion,
  HarnessUnsupportedError,
  type AcpHarness,
  type PlanRequest,
} from './acpHarness.js';
import { harnessPermission } from './acpHarnessPermissions.js';
import {
  dispatchedTool,
  editedFile,
  harnessToolName,
  ownedTool,
  type OwnedTool,
} from './acpHarnessTools.js';
import type { StartedAcpMcp } from './acpMcp.js';
import { ACP_CANCELLED_PERMISSION } from './acpPermissions.js';
import { AcpSession, type AcpClientHandlers, type AcpSessionInput } from './acpSession.js';

const CATEGORIES = { model: 'model', effort: 'thought_level' } as const;

function acceptedInput(harness: AcpHarness, input: AcpSessionInput): AcpSessionInput {
  if (input.botTools || input.projectRole)
    throw new Error(`${harness.definition.name} cannot run Bot or Project work yet.`);
  return harness.runtime.commandMcpServers || !input.mcpServers
    ? input
    : { ...input, mcpServers: input.mcpServers.filter((server) => !('command' in server)) };
}

/** Puts the harness's own request to leave planning the way every other harness asks it. */
async function leavePlan(
  { sessionId, toolCallId, planContent }: PlanRequest,
  { permission }: Pick<AcpClientHandlers, 'permission'>,
): Promise<{ outcome: string }> {
  const { outcome } = await permission({
    sessionId,
    toolCall: { toolCallId, kind: 'switch_mode', rawInput: { plan: planContent } },
    options: [
      { optionId: 'approved', kind: 'allow_once', name: 'Approve' },
      { optionId: 'cancelled', kind: 'reject_once', name: 'Keep planning' },
    ],
  });
  return { outcome: outcome.outcome === 'selected' ? outcome.optionId : 'cancelled' };
}

/** A session on a harness its definition describes in full. */
export class AcpHarnessSession extends AcpSession {
  private currentAutonomy: Autonomy;
  private modes?: SessionModeState | null | undefined;
  private readonly ownedCalls = new Map<string, OwnedTool>();
  private readonly skippedServers: readonly string[];
  private lostControl = false;
  /** What the harness called itself in its answer to `initialize`. */
  agentVersion?: string | undefined;

  constructor(
    private readonly harness: AcpHarness,
    input: AcpSessionInput,
  ) {
    const { provider, definition, runtime } = harness;
    const designSystem = input.sessionPurpose === 'design' ? undefined : input.appDesignSystem;
    const guidance = [
      designSystem && designSystemAppGuidance(designSystem),
      input.systemPromptAppend?.trim(),
    ]
      .filter(Boolean)
      .join('\n\n');
    super(
      {
        provider,
        label: definition.name,
        closedMessage: `${definition.name} session is closed.`,
        effortConfigId: 'reasoning_effort',
        eventsConfig: {
          provider,
          label: definition.name,
          messageId: ({ messageId }) => messageId ?? undefined,
          supportCompaction: true,
        },
        catalogOptions: {
          provider,
          clientOwnedCommands: new Set(runtime.hiddenCommands),
          deduplicate: true,
        },
        mcpCheckCapabilities: true,
        mcpAliasOwned: true,
        deferSeedUntilAck: true,
        ...(guidance ? { guidance } : {}),
      },
      acceptedInput(harness, input),
      (handlers) =>
        createHarnessClient(
          harness,
          { cwd: input.cwd, effort: input.reasoningEffort, env: input.extraEnv },
          {
            ...handlers,
            leavePlan: (request) => leavePlan(request, handlers),
            elicitation: (request, signal) =>
              handlers.isClosed()
                ? Promise.resolve({ action: 'cancel' })
                : mcpElicitation(request, input.interactions, signal),
          },
        ),
    );
    this.currentAutonomy = input.autonomy ?? 'low';
    this.skippedServers = runtime.commandMcpServers
      ? []
      : (input.mcpServers ?? []).flatMap((server) => ('command' in server ? [server.name] : []));
    this.hooks = {
      afterInitialize: (initialized, abort) => {
        this.agentVersion = harnessVersion(initialized);
        return acceptHarness(harness, this.client, initialized, abort);
      },
      sessionMeta: () => runtime.sessionMeta ?? undefined,
      beforePrompt: async () => {
        await this.assertControls();
        return undefined;
      },
      takeInitialBackgroundEvents: () => this.skippedServerNotice(),
      transformNotification: (notification) => this.readNotification(notification),
    };
  }

  get autonomy(): Autonomy {
    return this.currentAutonomy;
  }

  /** The effort is fixed at launch when the harness offers no option to change it. */
  get effortNeedsRestart(): boolean {
    return this.harness.runtime.launchEffort !== null && !this.optionFor('effort');
  }

  setAutonomy(autonomy: Autonomy): Promise<void> {
    this.currentAutonomy = autonomy;
    return Promise.resolve();
  }

  setInteractionMode(mode: SessionInteractionMode): Promise<void> {
    return this.change(async () => {
      await this.applyMode(mode);
      this.interactionMode = mode;
    });
  }

  override setModel(settings: ProviderModelSettings): Promise<void> {
    return super.setModel(
      this.effortNeedsRestart ? { ...settings, reasoningEffort: undefined } : settings,
    );
  }

  override async *stream(
    ...args: Parameters<AcpSession['stream']>
  ): AsyncGenerator<NormalizedEvent, void, undefined> {
    const command = /^\s*\/([^\s/]+)/.exec(args[0])?.[1];
    if (command && this.harness.runtime.hiddenCommands.includes(command.toLowerCase()))
      throw new Error(
        `/${command} would change ${this.config.label}'s approvals or mode behind DROIDEX. Use the controls under the message box instead.`,
      );
    try {
      yield* super.stream(...args);
    } catch (error) {
      throw harnessError(this.harness.definition, error);
    }
  }

  protected override optionId(option: 'model' | 'effort'): string {
    return this.optionFor(option)?.id ?? super.optionId(option);
  }

  protected override async initializeClient(abort: AbortSignal): Promise<InitializeResponse> {
    try {
      return await super.initializeClient(abort);
    } catch (error) {
      if (abort.aborted) throw error;
      throw await explainFailedStart(this.harness, await this.client.diagnostic(error));
    }
  }

  protected override async openNewSession(
    cwd: string,
    mcpServers: StartedAcpMcp['servers'],
  ): Promise<NewSessionResponse> {
    const created = await super.openNewSession(cwd, mcpServers);
    this.modes = created.modes;
    return created;
  }

  protected override async openResumedSession(
    ...args: Parameters<AcpSession['openResumedSession']>
  ): Promise<ResumeSessionResponse> {
    const resumed = await super.openResumedSession(...args);
    this.modes = resumed.modes;
    return resumed;
  }

  protected override async diagnoseOpenError(error: unknown): Promise<Error> {
    if (error instanceof HarnessUnsupportedError) return error;
    return harnessError(this.harness.definition, await this.client.diagnostic(error));
  }

  protected override handlePermission(
    request: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> {
    if (this.isClosed || this.lostControl || request.sessionId !== this.sessionId)
      return Promise.resolve(ACP_CANCELLED_PERMISSION);
    const toolCall = dispatchedTool(request.toolCall, this.harness.runtime);
    return harnessPermission(
      { ...request, toolCall },
      {
        provider: this.provider,
        appSessionId: this.input.appSessionId ?? this.providerSessionId,
        autonomy: this.currentAutonomy,
        interactionMode: this.interactionMode,
        announced: this.mapper?.toolCall(toolCall.toolCallId),
        owned: this.ownedCalls.get(toolCall.toolCallId) ?? this.ownedTool(toolCall),
        interactions: this.input.interactions,
        signal: this.permissionAbort.signal,
      },
    );
  }

  private optionFor(option: 'model' | 'effort'): SessionConfigOption | undefined {
    return this.configOptions.find(({ category }) => category === CATEGORIES[option]);
  }

  private modeOption(): SessionConfigOption | undefined {
    return this.configOptions.find(({ category }) => category === 'mode');
  }

  // The pinned options go first: their answer also carries what a command in the
  // harness changed since the last one.
  private assertControls(): Promise<void> {
    return this.change(async () => {
      const { pinnedOptions } = this.harness.runtime;
      for (const [id, value] of Object.entries(pinnedOptions)) {
        if (this.configOptions.some((option) => option.id === id)) await this.configure(id, value);
        if (this.configOptions.find((option) => option.id === id)?.currentValue !== value)
          throw new Error(
            `${this.config.label} would not set ${id} to ${value}, so DROIDEX cannot answer its approvals. Update it and try again.`,
          );
      }
      await this.applyMode(this.interactionMode);
      this.lostControl = false;
    });
  }

  private async applyMode(mode: SessionInteractionMode): Promise<void> {
    const selected = this.harness.runtime.modes[mode === 'spec' ? 'spec' : 'auto'];
    const option = this.modeOption();
    if (option) {
      if (option.currentValue !== selected) await this.configure(option.id, selected);
      if (this.modeOption()?.currentValue !== selected)
        throw new Error(`${this.config.label} could not switch to ${mode} mode.`);
      return;
    }
    // With nothing advertised, a session starts in the mode that acts.
    if (!this.modes && mode !== 'spec') return;
    if (this.modes?.currentModeId === selected) return;
    await this.client.connection.agent.request('session/set_mode', {
      sessionId: this.providerSessionId,
      modeId: selected,
    });
    this.requireOpen();
    this.modes = { availableModes: this.modes?.availableModes ?? [], currentModeId: selected };
  }

  private ownedTool(tool: RequestPermissionRequest['toolCall']): OwnedTool | undefined {
    return ownedTool(tool, this.ownedServerAliases, this.harness.runtime.toolNameMeta);
  }

  private readNotification(notification: SessionNotification): SessionNotification {
    let { update } = notification;
    if (update.sessionUpdate === 'current_mode_update')
      this.modes = {
        availableModes: this.modes?.availableModes ?? [],
        currentModeId: update.currentModeId,
      };
    if (
      update.sessionUpdate === 'current_mode_update' ||
      update.sessionUpdate === 'config_option_update'
    )
      this.stopIfControlWasLost();
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')
      return notification;
    update = dispatchedTool(update, this.harness.runtime);
    const announced = this.mapper?.toolCall(update.toolCallId);
    // Some harnesses announce a call before they know its kind, then say it.
    const isRefined = !announced || (update.kind ?? announced.kind) !== announced.kind;
    const owned = isRefined ? this.ownedTool(update) : undefined;
    if (owned) this.ownedCalls.set(update.toolCallId, owned);
    const name =
      (isRefined ? harnessToolName(update, owned, this.harness.runtime.toolNameMeta) : undefined) ??
      announced?.name;
    const edited =
      (update.kind ?? announced?.kind) === 'edit' && typeof announced?.rawInput !== 'string'
        ? editedFile(update)
        : undefined;
    return {
      ...notification,
      update: {
        ...update,
        ...(name ? { name } : {}),
        ...(edited ? { rawInput: edited } : {}),
      },
    };
  }

  // A harness can be told to stop asking from outside DROIDEX. The running turn
  // ends then, and the next one sets the controls again before it starts.
  private stopIfControlWasLost(): void {
    if (!this.queue || this.queue.isEnded || this.lostControl) return;
    const { pinnedOptions, modes } = this.harness.runtime;
    const unpinned = Object.entries(pinnedOptions).some(([id, value]) =>
      this.configOptions.some((option) => option.id === id && option.currentValue !== value),
    );
    const mode = this.modeOption()?.currentValue ?? this.modes?.currentModeId;
    const isKnownMode = mode === undefined || mode === modes.auto || mode === modes.spec;
    if (!unpinned && isKnownMode) return;
    this.lostControl = true;
    if (this.mapper)
      this.queue.push(
        this.mapper.status(
          `${this.config.label} turned its approvals off, so DROIDEX stopped this turn. The next one turns them on again.`,
        ),
      );
    void this.interrupt().catch(() => this.close());
  }

  private skippedServerNotice(): NormalizedEvent[] {
    if (!this.mapper || this.skippedServers.length === 0) return [];
    return [
      this.mapper.status(
        `${this.config.label} takes MCP servers only by URL here, so these are off in this chat: ${this.skippedServers.join(', ')}.`,
      ),
    ];
  }
}
