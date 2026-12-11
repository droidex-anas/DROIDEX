import { homedir } from 'node:os';
import type {
  InitializeResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type { Autonomy, SessionInteractionMode } from '@droidex/protocol';
import { childEnv } from '../../childEnv.js';
import type { ProviderChildSession, ProviderProcess } from '../session.js';
import { SessionAutonomy } from '../sessionAutonomy.js';
import { AcpClient } from '../acp/acpClient.js';
import { DEVIN_EVENTS_CONFIG } from '../acp/acpEvents.js';
import type { StartedAcpMcp } from '../acp/acpMcp.js';
import { ACP_CANCELLED_PERMISSION } from '../acp/acpPermissions.js';
import {
  AcpSession,
  type AcpClientHandlers,
  type AcpSessionConfig,
  type AcpSessionInput,
} from '../acp/acpSession.js';
import { authenticateDevin } from './devinCredentials.js';
import { devinPermission } from './devinPermissions.js';
import { devinChildId, DevinSubagents } from './devinSubagents.js';
import { DevinTerminals } from './devinTerminals.js';

const MODES: Record<Autonomy, string> = {
  off: 'accept-edits',
  low: 'accept-edits',
  medium: 'smart',
  high: 'bypass',
};
const AUTONOMY_LEVELS: readonly Autonomy[] = ['off', 'low', 'medium', 'high'];

const DEVIN_SESSION_CONFIG: AcpSessionConfig = {
  provider: 'devin',
  label: 'Devin',
  closedMessage: 'This Devin session is closed.',
  effortConfigId: 'thought_level',
  eventsConfig: DEVIN_EVENTS_CONFIG,
  prependGuidance: true,
  catalogOptions: {
    provider: 'devin',
    clientOwnedCommands: new Set([
      'ask',
      'plan',
      'code',
      'smart',
      'bypass',
      'fast',
      'bug',
      'btw',
      'rename',
    ]),
    isSkill: (command) => command._meta?.['cognition.ai/category'] === 'Skills',
  },
};

export function createDevinClient(
  executable: string,
  cwd: string,
  terminals: DevinTerminals,
  handlers: Pick<AcpClientHandlers, 'update' | 'permission'>,
  extraEnv?: Record<string, string>,
): AcpClient {
  return new AcpClient({
    label: 'Devin',
    cwd,
    command: executable,
    args: ['acp'],
    env: extraEnv ? { ...childEnv(), ...extraEnv } : childEnv(),
    clientCapabilities: {
      terminal: true,
      _meta: { 'cognition.ai/messageGrouping': true, 'cognition.ai/subagentSupport': true },
    },
    update: handlers.update,
    permission: handlers.permission,
    configureApp: (app) => {
      app
        .onRequest('terminal/create', ({ params }) => terminals.create(params))
        .onRequest('terminal/output', ({ params }) => terminals.output(params))
        .onRequest('terminal/wait_for_exit', ({ params }) => terminals.waitForExit(params))
        .onRequest('terminal/kill', ({ params }) => terminals.kill(params))
        .onRequest('terminal/release', ({ params }) => terminals.release(params));
    },
  });
}

export class DevinSession extends AcpSession {
  private readonly terminals: DevinTerminals;
  private readonly permissions: SessionAutonomy;
  private subagents?: DevinSubagents;

  constructor(executable: string, input: AcpSessionInput, persistOnCreate = false) {
    const cwd = input.cwd ?? homedir();
    const trimmedGuidance = input.systemPromptAppend?.trim();
    const guidance = trimmedGuidance && trimmedGuidance.length > 0 ? trimmedGuidance : undefined;
    let terminals!: DevinTerminals;
    super({ ...DEVIN_SESSION_CONFIG, guidance }, input, (handlers) => {
      terminals = new DevinTerminals(cwd, handlers.isActiveSession, handlers.update);
      return createDevinClient(executable, cwd, terminals, handlers, input.extraEnv);
    });
    this.terminals = terminals;
    this.permissions = new SessionAutonomy(input.autonomy ?? 'low', {
      write: () =>
        this.change(async () => {
          const autonomy = this.permissions.latestAutonomy;
          await this.configure('mode', this.interactionMode === 'spec' ? 'plan' : MODES[autonomy]);
          return autonomy;
        }),
      isApplied: () => true,
      isUnsafe: () =>
        AUTONOMY_LEVELS.indexOf(this.permissions.inForce) >
        AUTONOMY_LEVELS.indexOf(this.permissions.latestAutonomy),
      interrupt: () => this.interrupt(),
      close: () => this.close(),
      requireOpen: () => {
        this.requireOpen();
      },
    });
    this.hooks = {
      afterInitialize: (initialized, abort) =>
        authenticateDevin(this.client, initialized.authMethods, abort),
      newSessionMeta: () =>
        persistOnCreate && this.capabilities?._meta?.['cognition.ai/persistOnCreate'] === true
          ? { 'cognition.ai/persistOnCreate': true }
          : undefined,
      afterSessionOpened: () => {
        this.subagents ??= new DevinSubagents(
          this.input.appSessionId ?? this.providerSessionId,
          this.providerSessionId,
        );
      },
      onTurnStart: () => {
        this.terminals.startTurn();
      },
      beforePrompt: async () => {
        // A revocation Devin has not confirmed must not reach the next prompt.
        while (!this.permissions.isApplied) await this.permissions.synchronize();
      },
      takeInitialBackgroundEvents: () => this.subagents?.takeReplayedChildren() ?? [],
      onInterruptStart: () => {
        this.subagents?.cancelPermissions();
        return this.terminals.interrupt();
      },
      onClosingSync: () => {
        this.permissions.stop();
        this.subagents?.close();
      },
      onClientClosedSync: () => {
        this.subagents?.close();
      },
      cleanupAsyncResources: () => this.terminals.close(),
      onReplayNotification: (notification) => {
        this.subagents?.replay(notification);
      },
      transformNotification: (notification) => {
        const resolved = this.terminals.resolve(notification);
        const childEvents = this.subagents?.map(resolved);
        if (!childEvents) return resolved;
        for (const event of childEvents) this.emitBackground(event);
        return undefined;
      },
    };
  }

  get autonomy(): Autonomy {
    return this.permissions.selection;
  }

  onProcessRootsChanged(listener: (roots: readonly ProviderProcess[]) => void): () => void {
    return this.terminals.onProcessRootsChanged(listener);
  }

  restoreChildren(children: readonly ProviderChildSession[]): void {
    if (!this.isClosed) this.subagents?.restore(children);
  }

  setAutonomy(autonomy: Autonomy): Promise<void> {
    return this.permissions.set(autonomy);
  }

  setInteractionMode(mode: SessionInteractionMode): Promise<void> {
    return this.change(async () => {
      await this.configure('mode', mode === 'spec' ? 'plan' : MODES[this.autonomy]);
      this.interactionMode = mode;
    });
  }

  async delete(): Promise<void> {
    if (this.sessionId && this.capabilities?.sessionCapabilities?.delete)
      await this.client.connection.agent.request(
        'session/delete',
        { sessionId: this.sessionId },
        { cancellationSignal: AbortSignal.timeout(1000), stopWaitingOnCancel: true },
      );
  }

  protected override initializeClient(): Promise<InitializeResponse> {
    return this.client.initialize();
  }

  protected override async openResumedSession(
    resumeId: string,
    cwd: string,
    mcpServers: StartedAcpMcp['servers'],
  ): Promise<void> {
    if (!this.capabilities?.loadSession) throw new Error('Devin cannot load saved conversations.');
    this.sessionId = resumeId;
    this.subagents = new DevinSubagents(this.input.appSessionId ?? resumeId, resumeId);
    const loaded = await this.client.connection.agent.request('session/load', {
      sessionId: resumeId,
      cwd,
      mcpServers,
    });
    this.requireOpen();
    if (loaded.configOptions) this.configOptions = loaded.configOptions;
  }

  protected override handlePermission(
    request: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> {
    const childId = devinChildId(request.toolCall);
    let signal: AbortSignal | undefined;
    if (childId) signal = this.subagents?.permissionSignal(childId);
    else if (this.queue) signal = this.permissionAbort.signal;
    if (this.isClosed || !signal || request.sessionId !== this.sessionId)
      return Promise.resolve(ACP_CANCELLED_PERMISSION);
    return devinPermission(
      this.input.appSessionId ?? this.providerSessionId,
      request,
      this.input.interactions,
      signal,
    );
  }
}
