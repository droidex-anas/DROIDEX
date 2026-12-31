import { setTimeout as delay } from 'node:timers/promises';
import {
  RequestError,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import { HARNESSES, type Autonomy, type SessionInteractionMode } from '@droidex/protocol';
import { isReadOnlyBot } from '../../bot/botMcpServer.js';
import type { AcpCatalogOptions } from '../acp/acpCatalog.js';
import { AcpClient } from '../acp/acpClient.js';
import { OPENCODE_EVENTS_CONFIG } from '../acp/acpEvents.js';
import { selectValues } from '../acp/acpModels.js';
import { ACP_CANCELLED_PERMISSION } from '../acp/acpPermissions.js';
import { AcpSession, type AcpClientHandlers, type AcpSessionInput } from '../acp/acpSession.js';
import { wrapOpenCodeInvocation } from './opencodeExecutable.js';
import { isOpenCodeHarnessProcess } from './opencodeHarnessProcesses.js';
import { openCodeEnvironment, type OpenCodePolicy } from './opencodePermissionConfig.js';
import { openCodeElicitation, openCodePermission } from './opencodePermissions.js';

const MODEL_CORRECTION_MS = 3_000;

export class OpenCodeLaunchError extends Error {
  constructor(cause: Error) {
    super(cause.message, { cause });
    this.name = 'OpenCodeLaunchError';
  }
}

export function openCodeAuthRequiredError(error: unknown): Error | undefined {
  if (error instanceof RequestError && error.code === -32000)
    return new Error(
      'OpenCode requires authentication. Run `opencode auth login` in the terminal, then retry.',
    );
  return undefined;
}

const OPENCODE_CATALOG_OPTIONS: AcpCatalogOptions = {
  provider: 'opencode',
  clientOwnedCommands: new Set(['build', 'plan']),
  deduplicate: true,
};

export function createOpenCodeClient(
  executable: string,
  cwd: string,
  handlers: Pick<AcpClientHandlers, 'update' | 'permission'> & {
    elicitation: (
      request: CreateElicitationRequest,
      signal: AbortSignal,
    ) => Promise<CreateElicitationResponse>;
  },
  version?: string,
  policy: OpenCodePolicy = 'session',
  extraEnv?: Readonly<Record<string, string>>,
  instructions?: string,
): AcpClient {
  const invocation = wrapOpenCodeInvocation(executable, [...HARNESSES.opencode.cli.launchArgs]);
  return new AcpClient({
    label: 'OpenCode',
    cwd,
    command: invocation.execPath,
    args: invocation.execArgs,
    env: openCodeEnvironment(process.env, policy, extraEnv, version, { instructions, cwd }),
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    filterJsonRpcStdout: true,
    clientCapabilities: {
      terminal: false,
      session: { compaction: {} },
      elicitation: { form: {} },
    },
    update: handlers.update,
    permission: handlers.permission,
    configureApp: (app) => {
      app.onRequest('elicitation/create', ({ params, signal }) =>
        handlers.elicitation(params, signal),
      );
    },
    wrapLaunchError: (failure) => new OpenCodeLaunchError(failure),
    isLaunchError: (error) => error instanceof OpenCodeLaunchError,
  });
}

function permissionPolicy({ projectRole, botTools }: AcpSessionInput): OpenCodePolicy {
  if (projectRole === 'lead') return 'projectLead';
  if (projectRole === 'rescue') return 'projectRescue';
  return isReadOnlyBot(botTools) ? 'botReader' : 'session';
}

export class OpenCodeSession extends AcpSession {
  private currentAutonomy: Autonomy;
  private modelsCorrected?: () => void;

  constructor(executable: string, input: AcpSessionInput, version?: string) {
    super(
      {
        provider: 'opencode',
        label: 'OpenCode',
        closedMessage: 'OpenCode session is closed.',
        effortConfigId: 'effort',
        eventsConfig: OPENCODE_EVENTS_CONFIG,
        catalogOptions: OPENCODE_CATALOG_OPTIONS,
        mcpCheckCapabilities: true,
        mcpAliasOwned: true,
        deferSeedUntilAck: true,
      },
      input,
      (handlers) =>
        createOpenCodeClient(
          executable,
          input.cwd,
          {
            ...handlers,
            elicitation: (request, signal) => {
              if (handlers.isClosed()) return Promise.resolve({ action: 'cancel' });
              return openCodeElicitation(request, input.interactions, signal);
            },
          },
          version,
          permissionPolicy(input),
          // A Bot child can start from anyone's pull request, and this checkout's plugins would
          // run before DROIDEX sees a step.
          input.botTools
            ? { ...input.extraEnv, OPENCODE_DISABLE_PROJECT_CONFIG: '1' }
            : input.extraEnv,
        ),
    );
    this.currentAutonomy = input.autonomy ?? 'low';
  }

  get autonomy(): Autonomy {
    return this.currentAutonomy;
  }

  isHarnessProcess(command: string): 'self' | false {
    return isOpenCodeHarnessProcess(command);
  }

  /**
   * OpenCode opens with its built-in model list and corrects it a second later,
   * once each account has said what it can use. It says nothing when the first
   * list was right.
   */
  async whenModelsCorrected(signal: AbortSignal): Promise<void> {
    await Promise.race([
      new Promise<void>((resolve) => {
        this.modelsCorrected = resolve;
      }),
      delay(MODEL_CORRECTION_MS, undefined, { signal }),
    ]);
  }

  protected override handleNotification(notification: SessionNotification): void {
    super.handleNotification(notification);
    if (notification.update.sessionUpdate === 'config_option_update') this.modelsCorrected?.();
  }

  setAutonomy(autonomy: Autonomy): Promise<void> {
    this.currentAutonomy = autonomy;
    return Promise.resolve();
  }

  setInteractionMode(mode: SessionInteractionMode): Promise<void> {
    return this.change(async () => {
      const selected = mode === 'spec' ? 'plan' : 'build';
      let option = this.configOptions.find((value) => value.id === 'mode');
      if (!option) {
        this.interactionMode = mode;
        return;
      }
      if (!selectValues(option).includes(selected))
        throw new Error(`OpenCode ${selected} mode is unavailable for this session.`);
      if (option.currentValue !== selected) {
        await this.configure('mode', selected);
        option = this.configOptions.find((value) => value.id === 'mode');
      }
      if (option?.currentValue !== selected)
        throw new Error(`OpenCode could not activate ${selected} mode.`);
      this.interactionMode = mode;
    });
  }

  protected override async diagnoseOpenError(error: unknown): Promise<Error> {
    return openCodeAuthRequiredError(error) ?? (await this.client.diagnostic(error));
  }

  protected override handlePermission(
    request: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> {
    if (this.isClosed || request.sessionId !== this.sessionId)
      return Promise.resolve(ACP_CANCELLED_PERMISSION);
    return openCodePermission(
      this.input.appSessionId ?? this.providerSessionId,
      request,
      this.input.interactions,
      this.permissionAbort.signal,
      {
        autonomy: this.currentAutonomy,
        interactionMode: this.interactionMode,
        ownedServerAliases: this.ownedServerAliases,
      },
    );
  }
}
