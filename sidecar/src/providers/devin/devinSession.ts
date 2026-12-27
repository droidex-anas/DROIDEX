import { randomUUID } from 'node:crypto';
import type {
  InitializeResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { z } from 'zod';
import { HARNESSES, type Autonomy, type SessionInteractionMode } from '@droidex/protocol';
import { isReadOnlyBot } from '../../bot/botMcpServer.js';
import { errMsg } from '../../errors.js';
import { childEnv } from '../../childEnv.js';
import { asksFirst, type ProviderChildSession, type ProviderProcess } from '../session.js';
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
import { devinMcpOff } from './devinMcpOff.js';
import { authenticateDevin } from './devinCredentials.js';
import { devinPermission } from './devinPermissions.js';
import { devinChildId, DevinSubagents } from './devinSubagents.js';
import { DevinTerminals } from './devinTerminals.js';

const NATIVE_MODE_ORDER = ['accept-edits', 'smart', 'bypass'] as const;
const MODES: Record<Autonomy, (typeof NATIVE_MODE_ORDER)[number]> = {
  off: 'accept-edits',
  low: 'accept-edits',
  medium: 'smart',
  high: 'bypass',
  bypass: 'bypass',
};
const DEVIN_SESSION_CONFIG: AcpSessionConfig = {
  provider: 'devin',
  label: 'Devin',
  closedMessage: 'This Devin session is closed.',
  effortConfigId: 'thought_level',
  eventsConfig: DEVIN_EVENTS_CONFIG,
  guidanceAfterPrompt: true,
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

const devinCompactionSchema = z.object({ sessionId: z.string(), status: z.string() });

export function createDevinClient(
  executable: string,
  cwd: string,
  terminals: DevinTerminals,
  handlers: Pick<AcpClientHandlers, 'update' | 'permission'>,
  extraEnv?: Readonly<Record<string, string>>,
): AcpClient {
  const env = childEnv();
  const mcpOff = devinMcpOff(env);
  return new AcpClient({
    label: 'Devin',
    cwd,
    command: executable,
    args: [...mcpOff.args, ...HARNESSES.devin.cli.launchArgs],
    env: { ...env, ...extraEnv, ...mcpOff.env },
    clientCapabilities: {
      terminal: true,
      _meta: { 'cognition.ai/messageGrouping': true, 'cognition.ai/subagentSupport': true },
    },
    update: handlers.update,
    permission: handlers.permission,
    configureApp: (app) => {
      app
        // Devin reports a compaction its own way, often after the turn has ended.
        .onNotification(
          '_cognition.ai/compaction',
          (params) => devinCompactionSchema.parse(params),
          ({ params: { sessionId, status } }) => {
            if (status !== 'completed') return;
            handlers.update({
              sessionId,
              update: { sessionUpdate: 'compaction_update', compactionId: randomUUID(), status },
            });
          },
        )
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
  private autoFix = false;

  constructor(executable: string, input: AcpSessionInput, persistOnCreate = false) {
    const { cwd } = input;
    let terminals: DevinTerminals | undefined;
    super(DEVIN_SESSION_CONFIG, input, (handlers) => {
      terminals = new DevinTerminals(
        cwd,
        handlers.isActiveSession,
        handlers.update,
        input.extraEnv,
      );
      return createDevinClient(executable, cwd, terminals, handlers, input.extraEnv);
    });
    if (!terminals) throw new Error('Devin terminal client did not initialize.');
    this.terminals = terminals;
    this.permissions = new SessionAutonomy(input.autonomy ?? 'low', {
      write: () =>
        this.change(async () => {
          const autonomy = this.permissions.latestAutonomy;
          await this.configureMode(this.interactionMode, autonomy);
          return autonomy;
        }),
      isApplied: () => true,
      isUnsafe: () =>
        NATIVE_MODE_ORDER.indexOf(MODES[this.permissions.inForce]) >
        NATIVE_MODE_ORDER.indexOf(MODES[this.permissions.latestAutonomy]),
      interrupt: () => this.interrupt(),
      close: () => this.close(),
      requireOpen: () => {
        this.requireOpen();
      },
    });
    this.hooks = {
      afterInitialize: (initialized, abort) =>
        authenticateDevin(this.client, initialized.authMethods, abort),
      sessionMeta: () =>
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
      onTurnEnd: () => {
        this.terminals.publishPending();
      },
      beforePrompt: async (autoFix, signal, canSend) => {
        // A revocation can queue while a failed Auto-fix restore is being repaired.
        for (;;) {
          while (!this.permissions.isApplied) await this.permissions.synchronize();
          if (this.autoFix === autoFix || signal.aborted || this.isClosed) return;
          // Refused once is refused: the turn closes without asking again.
          if (canSend?.(signal) === false) return false;
          await this.setAutoFix(autoFix);
        }
      },
      afterPrompt: async (completed) => {
        if (this.autoFix)
          await this.setAutoFix(false).catch((error: unknown) => {
            if (completed) throw error;
            console.warn('Devin Auto-fix permission restoration failed:', errMsg(error));
          });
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
      await this.configureMode(mode, this.autonomy);
      this.interactionMode = mode;
    });
  }

  private setAutoFix(active: boolean): Promise<void> {
    return this.change(async () => {
      if (this.isClosed) return;
      const autonomy = this.permissions.latestAutonomy;
      if (
        this.interactionMode !== 'spec' &&
        (autonomy === 'high' ||
          autonomy === 'bypass' ||
          this.permissions.inForce === 'high' ||
          this.permissions.inForce === 'bypass')
      )
        await this.configureMode(this.interactionMode, autonomy, active);
      this.autoFix = active;
    });
  }

  private configureMode(
    mode: SessionInteractionMode,
    autonomy: Autonomy,
    autoFix = this.autoFix,
  ): Promise<void> {
    // Devin's own read-only mode. Its commands still ask, and DROIDEX refuses them.
    if (isReadOnlyBot(this.input.botTools)) return this.configure('mode', 'ask');
    const level =
      asksFirst(this.input) || (autoFix && (autonomy === 'high' || autonomy === 'bypass'))
        ? 'low'
        : autonomy;
    return this.configure('mode', mode === 'spec' ? 'plan' : MODES[level]);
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
  ): Promise<ResumeSessionResponse> {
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
    return loaded;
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
    const { toolCallId } = request.toolCall;
    const storedToolCall = childId
      ? this.subagents?.toolCall(childId, toolCallId)
      : this.mapper?.toolCall(toolCallId);
    return devinPermission(
      this.input.appSessionId ?? this.providerSessionId,
      request,
      this.input.interactions,
      signal,
      { storedToolCall, ownedServerNames: this.input.ownedMcpServerNames },
    );
  }
}
