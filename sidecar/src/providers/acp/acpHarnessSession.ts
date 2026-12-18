import { homedir } from 'node:os';
import {
  RequestError,
  type AuthenticateResponse,
  type InitializeResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk/unstable';
import {
  PROVIDER_LABELS,
  PROVIDER_SIGN_IN_COMMANDS,
  type Autonomy,
  type SessionInteractionMode,
} from '@droidex/protocol';
import { childEnv } from '../../childEnv.js';
import { CANVAS_MCP_SERVER_NAME } from '../../canvas/canvasMcpNames.js';
import { sessionGuidance } from '../../sessionGuidance.js';
import { mcpElicitation } from '../mcpElicitation.js';
import type { ProviderInteractions } from '../interactions.js';
import type { ProviderModelSettings, ProviderSession } from '../session.js';
import { AcpClient } from './acpClient.js';
import type { AcpEventsConfig } from './acpEvents.js';
import { acpToolName } from './acpEvents.js';
import type { StartedAcpMcp } from './acpMcp.js';
import {
  acpConfigOption,
  mergeConfigOptions,
  responseConfigOptions,
  selectValues,
  type AcpConfigRole,
} from './acpModels.js';
import {
  ACP_CANCELLED_PERMISSION,
  acpAutonomyAllows,
  acpPermissionKind,
  acpPermissionSignature,
  rejectAcpPermission,
  resolveAcpPermissionApproval,
} from './acpPermissions.js';
import { AcpSession, type AcpClientHandlers, type AcpSessionInput } from './acpSession.js';
import { wrapAcpInvocation } from './acpExecutable.js';
import type { AcpHarness } from './acpAgents.js';

// DROIDEX owns the mode and autonomy controls; compact remains available because
// it is a real session action.
const CLIENT_OWNED_COMMANDS = new Set([
  'build',
  'plan',
  'always-approve',
  'allow-all',
  'permissions',
  'reset-allowed-tools',
  'autopilot',
]);

export class AcpHarnessLaunchError extends Error {
  constructor(cause: Error) {
    super(cause.message, { cause });
    this.name = 'AcpHarnessLaunchError';
  }
}

export function acpHarnessAuthRequiredError(error: unknown, agent: AcpHarness): Error | undefined {
  if (!(error instanceof RequestError) || error.code !== -32000) return undefined;
  return new Error(
    `${PROVIDER_LABELS[agent.kind]} requires authentication. Run \`${PROVIDER_SIGN_IN_COMMANDS[agent.kind]}\` in the terminal, then retry.`,
  );
}

export async function authenticateAcpHarness(
  client: AcpClient,
  agent: AcpHarness,
  initialized: InitializeResponse,
  signal: AbortSignal,
): Promise<{ methodId: string; response: AuthenticateResponse } | undefined> {
  if (!agent.authMethod) return undefined;
  const methodId = agent.authMethod(initialized);
  if (!methodId)
    throw new Error(
      `${PROVIDER_LABELS[agent.kind]} is signed out. Run \`${PROVIDER_SIGN_IN_COMMANDS[agent.kind]}\` in the terminal, then retry.`,
    );
  const response = await client.connection.agent.request(
    'authenticate',
    { methodId },
    { cancellationSignal: signal, stopWaitingOnCancel: true },
  );
  return { methodId, response };
}

export function createAcpHarnessClient(
  agent: AcpHarness,
  executable: string,
  cwd: string,
  handlers: Pick<AcpClientHandlers, 'update' | 'permission' | 'isClosed'>,
  interactions: ProviderInteractions,
  processEnv?: NodeJS.ProcessEnv,
  extraEnv?: Readonly<Record<string, string>>,
): AcpClient {
  const env = {
    ...(agent.environment?.(processEnv) ?? childEnv(processEnv)),
    ...extraEnv,
  };
  let invocation: ReturnType<typeof wrapAcpInvocation>;
  try {
    invocation = wrapAcpInvocation(executable, [...agent.acpArgs], env);
  } catch (error) {
    throw new AcpHarnessLaunchError(error instanceof Error ? error : new Error(String(error)));
  }
  return new AcpClient({
    label: PROVIDER_LABELS[agent.kind],
    cwd,
    command: invocation.execPath,
    args: invocation.execArgs,
    env: invocation.env,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    filterJsonRpcStdout: true,
    clientCapabilities: {
      terminal: false,
      session: { compaction: {} },
      elicitation: { form: {} },
    },
    initializeMeta: agent.initializeMeta,
    update: handlers.update,
    permission: handlers.permission,
    configureApp: (app) => {
      app.onRequest('elicitation/create', ({ params, signal }) =>
        handlers.isClosed()
          ? Promise.resolve({ action: 'cancel' })
          : mcpElicitation(params, interactions, signal),
      );
    },
    wrapLaunchError: (failure) => new AcpHarnessLaunchError(failure),
    isLaunchError: (error) => error instanceof AcpHarnessLaunchError,
  });
}

export class AcpHarnessSession extends AcpSession {
  private currentAutonomy: Autonomy;
  private startedCanvasTools?: ProviderSession['canvasTools'];
  private legacyRoles = new Set<'model' | 'mode'>();
  private rememberedReasoningEffort?: string;
  discardedResumeSettings?: ProviderSession['discardedResumeSettings'];
  accountLabel?: string;
  agentVersion?: string;

  constructor(
    private readonly agent: AcpHarness,
    executable: string,
    input: AcpSessionInput,
    processEnv?: NodeJS.ProcessEnv,
  ) {
    const label = PROVIDER_LABELS[agent.kind];
    const eventsConfig: AcpEventsConfig = {
      provider: agent.kind,
      label,
      messageId: (update) => {
        if (typeof update.messageId === 'string') return update.messageId;
        return typeof update._meta?.messageId === 'string' ? update._meta.messageId : undefined;
      },
      supportCompaction: true,
    };
    super(
      {
        provider: agent.kind,
        label,
        closedMessage: `${label} session is closed.`,
        effortConfigId: 'effort',
        eventsConfig,
        catalogOptions: {
          provider: agent.kind,
          clientOwnedCommands: CLIENT_OWNED_COMMANDS,
          deduplicate: true,
        },
        mcpCheckCapabilities: true,
        mcpAliasOwned: true,
        mcpDropUnsupportedOwned: true,
        deferSeedUntilAck: true,
        projectGuidance: sessionGuidance(undefined, undefined, input.projectRole),
      },
      input,
      (handlers) =>
        createAcpHarnessClient(
          agent,
          executable,
          input.cwd ?? homedir(),
          handlers,
          input.interactions,
          processEnv,
          input.extraEnv,
        ),
    );
    this.currentAutonomy = input.autonomy ?? 'low';
    this.hooks = {
      afterInitialize: async (initialized, abort) => {
        this.agentVersion = initialized.agentInfo?.version;
        const authenticated = await authenticateAcpHarness(this.client, agent, initialized, abort);
        this.accountLabel = authenticated
          ? agent.authAccountLabel?.(authenticated.methodId, authenticated.response)
          : undefined;
      },
      afterMcpStarted: ({ resumeId, ownedServerAliases }) => {
        const declaresCanvas = [...ownedServerAliases.values()].includes(CANVAS_MCP_SERVER_NAME);
        if (input.sessionPurpose === 'design' && !declaresCanvas)
          throw new Error(
            `${label} cannot open a Design chat because DROIDEX Canvas MCP tools are unavailable.`,
          );
        if (!resumeId) this.startedCanvasTools = declaresCanvas ? 'v2' : 'none';
        const extraAppend = input.systemPromptAppend?.trim();
        this.pendingGuidance =
          input.sessionPurpose === 'design'
            ? extraAppend && extraAppend.length > 0
              ? extraAppend
              : undefined
            : this.config.projectGuidance
              ? undefined
              : sessionGuidance(
                  input.sessionPurpose,
                  input.appDesignSystem,
                  undefined,
                  input.systemPromptAppend,
                  declaresCanvas,
                );
      },
    };
  }

  get autonomy(): Autonomy {
    return this.currentAutonomy;
  }

  get canvasTools(): ProviderSession['canvasTools'] {
    return this.startedCanvasTools;
  }

  isHarnessProcess(command: string): boolean | 'self' {
    return this.agent.controlsHarnessProcess?.(command) ?? false;
  }

  setAutonomy(autonomy: Autonomy): Promise<void> {
    this.currentAutonomy = autonomy;
    return Promise.resolve();
  }

  setInteractionMode(mode: SessionInteractionMode): Promise<void> {
    return this.change(async () => {
      let option = acpConfigOption(this.configOptions, 'mode');
      if (!this.agent.modeValues) {
        this.interactionMode = mode;
        return;
      }
      const candidates = mode === 'spec' ? this.agent.modeValues.spec : this.agent.modeValues.auto;
      if (!option) {
        // Grok accepts legacy session/set_mode but does not advertise the mode
        // list in session setup. A descriptor declaring mode values is also the
        // declaration that this legacy control exists.
        const declared = candidates[0];
        if (!declared) throw new Error(`${this.config.label} has no ${mode} interaction mode.`);
        await this.configureLegacy('mode', declared);
        this.interactionMode = mode;
        return;
      }
      const selected = candidates.find((value) => selectValues(option).includes(value));
      if (!selected) throw new Error(`${this.config.label} has no ${mode} interaction mode.`);
      if (option.currentValue !== selected) {
        await this.configureRole('mode', selected);
        option = acpConfigOption(this.configOptions, 'mode');
      }
      if (option?.currentValue !== selected)
        throw new Error(`${this.config.label} could not activate ${selected} mode.`);
      this.interactionMode = mode;
    });
  }

  override setModel(settings: ProviderModelSettings): Promise<void> {
    if (!settings.modelId && settings.reasoningEffort === undefined) return Promise.resolve();
    return this.change(async () => {
      const currentModel = acpConfigOption(this.configOptions, 'model')?.currentValue;
      const currentEffort = acpConfigOption(this.configOptions, 'effort')?.currentValue;
      const previousModel = typeof currentModel === 'string' ? currentModel : undefined;
      const previousEffort = typeof currentEffort === 'string' ? currentEffort : undefined;
      let modelChanged = false;
      try {
        // ACP adds the effort selector only after a reasoning model is selected.
        if (settings.modelId) {
          await this.configureRole('model', settings.modelId);
          modelChanged = true;
        }
        if (settings.reasoningEffort) {
          await this.configureRole('effort', settings.reasoningEffort);
          this.rememberedReasoningEffort = settings.reasoningEffort;
          return;
        }
        if (settings.reasoningEffort === null) {
          this.rememberedReasoningEffort = undefined;
          return;
        }
        const effort = this.rememberedReasoningEffort;
        if (!settings.modelId || !effort) return;
        const option = acpConfigOption(this.configOptions, 'effort');
        if (selectValues(option).includes(effort)) await this.configureRole('effort', effort);
      } catch (error) {
        if (modelChanged && previousModel && previousModel !== settings.modelId) {
          try {
            await this.configureRole('model', previousModel);
            const effort = acpConfigOption(this.configOptions, 'effort');
            if (previousEffort && selectValues(effort).includes(previousEffort))
              await this.configureRole('effort', previousEffort);
          } catch {
            await this.close().catch(() => undefined);
          }
        }
        throw error;
      }
    });
  }

  protected override async applyInitialModelSettings(resumeId?: string): Promise<void> {
    if (!resumeId) {
      await super.applyInitialModelSettings(resumeId);
      return;
    }
    await this.restoreModel(this.input);
  }

  // Stored launch settings describe the harness as it was when the chat last
  // ran. Restore each one the harness still offers; a removed model or effort
  // must not brick the chat.
  private async restoreModel(settings: ProviderModelSettings): Promise<void> {
    const discarded: NonNullable<ProviderSession['discardedResumeSettings']> = {};
    if (settings.modelId) {
      const model = acpConfigOption(this.configOptions, 'model');
      if (selectValues(model).includes(settings.modelId))
        await this.setModel({ modelId: settings.modelId });
      else discarded.modelId = settings.modelId;
    }
    if (settings.reasoningEffort) {
      const effort = acpConfigOption(this.configOptions, 'effort');
      if (selectValues(effort).includes(settings.reasoningEffort))
        await this.setModel({ reasoningEffort: settings.reasoningEffort });
      else discarded.reasoningEffort = settings.reasoningEffort;
    }
    if (discarded.modelId !== undefined || discarded.reasoningEffort !== undefined)
      this.discardedResumeSettings = discarded;
  }

  protected override async openResumedSession(
    resumeId: string,
    cwd: string,
    mcpServers: StartedAcpMcp['servers'],
  ): Promise<void> {
    if (!this.capabilities?.sessionCapabilities?.resume && !this.capabilities?.loadSession)
      throw new Error(`${this.config.label} cannot resume saved conversations.`);
    this.sessionId = resumeId;
    const method = this.capabilities.sessionCapabilities?.resume
      ? 'session/resume'
      : 'session/load';
    const resumed = await this.client.connection.agent.request(method, {
      sessionId: resumeId,
      cwd,
      mcpServers,
    });
    this.requireOpen();
    this.readResponseConfig(resumed);
  }

  protected override async openNewSession(
    cwd: string,
    mcpServers: StartedAcpMcp['servers'],
  ): Promise<void> {
    const created = await this.client.connection.agent.request('session/new', {
      cwd,
      mcpServers,
    });
    this.requireOpen();
    this.sessionId = created.sessionId;
    this.readResponseConfig(created);
  }

  protected override async diagnoseOpenError(error: unknown): Promise<Error> {
    return acpHarnessAuthRequiredError(error, this.agent) ?? (await this.client.diagnostic(error));
  }

  protected override applyConfigUpdate(next: readonly SessionConfigOption[]): void {
    this.configOptions = mergeConfigOptions(this.configOptions, next, this.legacyRoles);
    if (acpConfigOption(next, 'model')) this.legacyRoles.delete('model');
    if (acpConfigOption(next, 'mode')) this.legacyRoles.delete('mode');
  }

  protected override handlePermission(
    request: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> {
    if (this.isClosed || request.sessionId !== this.sessionId)
      return Promise.resolve(ACP_CANCELLED_PERMISSION);
    return acpHarnessPermission(
      this.input.appSessionId ?? this.providerSessionId,
      request,
      this.input.interactions,
      this.permissionAbort.signal,
      {
        provider: this.agent.kind,
        autonomy: this.currentAutonomy,
        interactionMode: this.interactionMode,
        ownedServerAliases: this.ownedServerAliases,
      },
    );
  }

  private readResponseConfig(response: {
    configOptions?: SessionConfigOption[] | null;
    models?: unknown;
    modes?: unknown;
  }): void {
    // Resume notifications can arrive before a response that carries no config
    // state of its own. An absent response shape is not an empty selector list.
    if (response.configOptions == null && response.models == null && response.modes == null) return;
    const config = responseConfigOptions(response, Boolean(this.agent.modeValues));
    this.configOptions = config.options;
    this.legacyRoles = new Set([
      ...(config.legacyModel ? (['model'] as const) : []),
      ...(config.legacyMode ? (['mode'] as const) : []),
    ]);
  }

  private async configureRole(role: AcpConfigRole, value: string): Promise<void> {
    const option = acpConfigOption(this.configOptions, role);
    if (!option) throw new Error(`${this.config.label} has no ${role} selector.`);
    if ((role === 'model' || role === 'mode') && this.legacyRoles.has(role)) {
      await this.configureLegacy(role, value);
      return;
    }
    await this.configure(option.id, value);
  }

  private async configureLegacy(role: 'model' | 'mode', value: string): Promise<void> {
    this.requireOpen();
    await this.client.connection.agent.request(
      role === 'model' ? 'session/set_model' : 'session/set_mode',
      role === 'model'
        ? { sessionId: this.providerSessionId, modelId: value }
        : { sessionId: this.providerSessionId, modeId: value },
    );
    this.requireOpen();
    const option = acpConfigOption(this.configOptions, role);
    this.configOptions = this.configOptions.map((entry) =>
      entry === option && entry.type === 'select' ? { ...entry, currentValue: value } : entry,
    );
  }
}

async function acpHarnessPermission(
  appSessionId: string,
  request: RequestPermissionRequest,
  interactions: ProviderInteractions,
  signal: AbortSignal,
  control: {
    provider: AcpHarness['kind'];
    autonomy: Autonomy;
    interactionMode: SessionInteractionMode;
    ownedServerAliases?: ReadonlyMap<string, string>;
  },
): Promise<RequestPermissionResponse> {
  if (signal.aborted || !interactions.isActive()) return ACP_CANCELLED_PERMISSION;
  const kind = acpPermissionKind(request.toolCall.kind);
  if (
    isTaskPermission(request.toolCall) ||
    (control.interactionMode === 'spec' && (kind === 'edit' || kind === 'exec'))
  )
    return rejectAcpPermission(request.options);
  const toolName = acpToolName(request.toolCall);
  const mcpTool = directMcpTool(request.toolCall, control.ownedServerAliases);
  return resolveAcpPermissionApproval({
    provider: control.provider,
    appSessionId,
    toolCall: request.toolCall,
    options: request.options,
    kind,
    confirmationType: kind,
    title: request.toolCall.title ?? toolName,
    detail: JSON.stringify(request.toolCall.rawInput ?? request.toolCall.title ?? ''),
    signature: acpPermissionSignature(control.provider, toolName, request.toolCall),
    ...(mcpTool ? { mcpTools: [mcpTool] } : {}),
    autoApprove: acpAutonomyAllows(kind, control.autonomy),
    interactions,
    signal,
  });
}

function directMcpTool(
  toolCall: RequestPermissionRequest['toolCall'],
  ownedServerAliases: ReadonlyMap<string, string> | undefined,
): { serverName: string; toolName: string } | undefined {
  if (!ownedServerAliases || toolCall.kind !== 'other' || typeof toolCall.name !== 'string')
    return undefined;
  for (const [alias, serverName] of ownedServerAliases) {
    const prefix = `${alias}_`;
    if (toolCall.name.startsWith(prefix) && toolCall.name.length > prefix.length)
      return { serverName, toolName: toolCall.name.slice(prefix.length) };
  }
  return undefined;
}

function isTaskPermission(toolCall: RequestPermissionRequest['toolCall']): boolean {
  if (acpToolName(toolCall).trim().toLowerCase() === 'task') return true;
  const input = toolCall.rawInput;
  return (
    typeof input === 'object' &&
    input !== null &&
    !Array.isArray(input) &&
    typeof (input as { subagent_type?: unknown }).subagent_type === 'string'
  );
}
