import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  InitializeResponse,
  NewSessionResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionResponse,
  SessionConfigOption,
  SessionModeState,
  SessionNotification,
  ToolCallUpdate,
  ToolKind,
} from '@agentclientprotocol/sdk/unstable';
import type { Autonomy, ReasoningEffort, SessionInteractionMode } from '@droidex/protocol';
import type { NormalizedEvent } from '../../normalize.js';
import { count } from '../../usage/tokenCounts.js';
import { logTurn } from '../../usage/turnLog.js';
import { objectValue } from '../../values.js';
import { mcpElicitation } from '../mcpElicitation.js';
import { selectValues } from './acpModels.js';
import {
  acceptHarness,
  createHarnessClient,
  explainFailedStart,
  harnessError,
  harnessVersion,
  HarnessUnsupportedError,
  isGated,
  type AcpHarness,
  type PlanRequest,
} from './acpHarness.js';
import { allowOnce, harnessPermission, roleDecision } from './acpHarnessPermissions.js';
import {
  callInput,
  harnessCall,
  harnessToolName,
  valueAt,
  type HarnessCall,
} from './acpHarnessTools.js';
import type { StartedAcpMcp } from './acpMcp.js';
import { ACP_CANCELLED_PERMISSION, rejectAcpPermission } from './acpPermissions.js';
import { AcpSession, type AcpClientHandlers, type AcpSessionInput } from './acpSession.js';

const ACTING = new Set<ToolKind>(['edit', 'delete', 'move', 'execute']);
/** An agent that only repeats what was refused ends its turn after this many tries. */
const MAX_FOLLOW_UPS = 3;
const CATEGORIES = { model: 'model', effort: 'thought_level' } as const;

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
  private readonly calls = new Map<string, HarnessCall>();
  private lostControl = false;
  private readonly asked = new Set<string>();
  /** A step was refused, and the agent has neither spoken nor used DROIDEX's tools since. */
  private wasRefused = false;
  /** `_meta` that carries DROIDEX's guidance into the harness's system prompt. */
  private guidanceMeta?: Readonly<Record<string, unknown>>;
  private placing?: Promise<unknown>;
  /** What the turn has used so far, where the harness says. */
  private turnUsage?: Record<string, unknown> | undefined;
  /** Since a step last completed. */
  private followUps = 0;
  /** What the harness called itself in its answer to `initialize`. */
  agentVersion?: string | undefined;

  constructor(
    private readonly harness: AcpHarness,
    input: AcpSessionInput,
  ) {
    const { provider, definition, runtime } = harness;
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
        mcpUrlOnly: !runtime.commandMcpServers,
        mcpAliasOwned: true,
        deferSeedUntilAck: true,
        guidanceAfterPrompt: true,
      },
      input,
      (handlers) =>
        createHarnessClient(
          harness,
          { cwd: input.cwd, effort: input.reasoningEffort, env: input.extraEnv },
          {
            ...handlers,
            leavePlan: (request) => leavePlan(request, handlers),
            elicitation: (request, requestSignal) => {
              const turnSignal = handlers.turnSignal();
              if (handlers.isClosed() || !turnSignal || turnSignal.aborted)
                return Promise.resolve({ action: 'cancel' });
              const signal = AbortSignal.any([requestSignal, turnSignal]);
              return mcpElicitation(request, input.interactions, signal);
            },
          },
        ),
    );
    this.currentAutonomy = input.autonomy ?? 'low';
    this.hooks = {
      afterInitialize: (initialized, abort) => {
        this.agentVersion = harnessVersion(initialized);
        return acceptHarness(harness, this.client, initialized, abort);
      },
      placeGuidance: (guidance, resuming) =>
        (this.placing = this.fillSystemPrompt(guidance, resuming)),
      sessionMeta: () =>
        runtime.sessionMeta || this.guidanceMeta
          ? { ...runtime.sessionMeta, ...this.guidanceMeta }
          : undefined,
      cleanupAsyncResources: async () => {
        const { guidanceFolder } = harness;
        // A folder still being written would outlast its removal.
        await this.placing?.catch(() => undefined);
        if (guidanceFolder) await rm(guidanceFolder, { recursive: true, force: true });
      },
      beforePrompt: async () => {
        await this.assertControls();
        return undefined;
      },
      onTurnStart: () => {
        this.asked.clear();
        this.wasRefused = false;
        this.followUps = 0;
        this.turnUsage = undefined;
      },
      onTurnEnd: () => {
        this.logTurnUsage();
      },
      carryOn: ({ aborted }) => {
        this.logTurnUsage();
        if (aborted || !this.wasRefused || this.followUps === MAX_FOLLOW_UPS) return undefined;
        this.wasRefused = false;
        this.followUps += 1;
        return 'One step was not allowed and did not run. What ran before it still counts. Go on with the work without that step, or say what you need.';
      },
      transformNotification: (notification) => this.readNotification(notification),
    };
  }

  get autonomy(): Autonomy {
    return this.currentAutonomy;
  }

  /** The effort is fixed at launch when the harness offers no option for it. */
  effortNeedsRestart(effort: ReasoningEffort | null): boolean {
    const { launchEffort } = this.harness.runtime;
    const option = this.optionFor('effort');
    if (!launchEffort || effort === null) return launchEffort !== null && !option;
    return launchEffort.levels.includes(effort) && !selectValues(option).includes(effort);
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

  // Launched with an effort, a harness may still offer an option that lacks it.
  protected override skipsUnlistedEffort(): boolean {
    return this.harness.runtime.launchEffort !== null;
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

  protected override async handlePermission(
    asked: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> {
    const signal = this.promptSignal;
    const { approvals } = this.harness;
    const { request, raised } = approvals?.read(asked) ?? { request: asked };
    const isStale = request.sessionId !== this.sessionId || !signal || signal.aborted;
    if (this.isClosed || this.lostControl || isStale) return ACP_CANCELLED_PERMISSION;
    const call = this.callOf(request.toolCall);
    this.asked.add(request.toolCall.toolCallId);
    // Writing over a file reads it first, and the harness alone would not ask about that.
    const decision =
      !isGated(this.input) && raised && call.kind === 'read'
        ? 'run'
        : roleDecision(this.input, call, approvals);
    if (decision === 'run') return allowOnce(request);
    if (decision === 'refuse') return this.refuse(request);
    // The feed learns what a dispatcher calls from the request, when that says it first.
    if (call.target) this.calls.set(request.toolCall.toolCallId, call);
    const answer = await harnessPermission(request, {
      provider: this.provider,
      appSessionId: this.input.appSessionId ?? this.providerSessionId,
      autonomy: this.currentAutonomy,
      interactionMode: this.interactionMode,
      call,
      interactions: this.input.interactions,
      signal,
    });
    const { outcome } = answer;
    const refused = request.options.some(
      ({ kind, optionId }) =>
        kind === 'reject_once' && outcome.outcome === 'selected' && outcome.optionId === optionId,
    );
    return refused ? this.refuse(request) : answer;
  }

  private refuse({ options }: RequestPermissionRequest): RequestPermissionResponse {
    this.wasRefused = isGated(this.input);
    return rejectAcpPermission(options);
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

  private async fillSystemPrompt(
    guidance: string,
    resuming: boolean,
  ): Promise<'kept' | 'resent' | undefined> {
    const { runtime, guidanceFolder } = this.harness;
    if (guidanceFolder) {
      const folder = join(guidanceFolder, '.github', 'instructions');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(
        join(folder, 'droidex.instructions.md'),
        `---\napplyTo: "**"\n---\n\n${guidance}\n`,
        { mode: 0o600 },
      );
      return 'resent';
    }
    const slot = runtime.systemPrompt;
    if (!slot || !('meta' in slot) || (resuming && !slot.onResume)) return undefined;
    if (slot.advertised && valueAt(this.capabilities?._meta, slot.meta) !== true) return undefined;
    this.guidanceMeta = slot.meta.reduceRight<Record<string, unknown> | string>(
      (inner, key) => ({ [key]: inner }),
      guidance,
    ) as Record<string, unknown>;
    return slot.onResume ? 'resent' : 'kept';
  }

  private callOf(tool: ToolCallUpdate): HarnessCall {
    const before = this.calls.get(tool.toolCallId);
    return harnessCall(tool, before, this.harness.runtime, this.ownedServerAliases);
  }

  private logTurnUsage(): void {
    const used = this.turnUsage;
    if (!used) return;
    this.turnUsage = undefined;
    const model = this.configOptions.find(({ category }) => category === 'model')?.currentValue;
    logTurn({
      harness: this.provider,
      sessionId: this.providerSessionId,
      cwd: this.input.cwd,
      model: typeof model === 'string' ? model : null,
      inputTokens: count(used.inputTokens),
      outputTokens: count(used.outputTokens),
      cacheWriteTokens: count(used.cachedWriteTokens),
      cacheReadTokens: count(used.cachedReadTokens),
      reasoningTokens: count(used.thoughtTokens),
    });
  }

  private readNotification(notification: SessionNotification): SessionNotification {
    const { update } = notification;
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
    const { turnUsageMeta } = this.harness.runtime;
    if (turnUsageMeta && update.sessionUpdate === 'usage_update')
      this.turnUsage = objectValue(valueAt(update._meta, turnUsageMeta)) ?? this.turnUsage;
    if (update.sessionUpdate === 'agent_message_chunk') this.wasRefused = false;
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')
      return notification;
    const call = this.callOf(update);
    if (update.status === 'completed') {
      this.followUps = 0;
      if (call.owned) this.wasRefused = false;
      this.stopIfItDidNotAsk(update.toolCallId, call);
    }
    if (update.status === 'completed' || update.status === 'failed')
      this.calls.delete(update.toolCallId);
    else this.calls.set(update.toolCallId, call);
    const name = harnessToolName(call);
    return {
      ...notification,
      update: {
        ...update,
        ...(name ? { name } : {}),
        ...(call.kind ? { kind: call.kind } : {}),
        ...(call.title ? { title: call.title } : {}),
        rawInput: call.change ?? callInput(call) ?? call.input,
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
    this.stopTurn(
      `${this.config.label} turned its approvals off, so DROIDEX stopped this turn. The next one turns them on again.`,
    );
  }

  /** A folder's or the user's settings can still turn DROIDEX's hook off, which shows only here. */
  private stopIfItDidNotAsk(toolCallId: string, { kind, name, target, owned }: HarnessCall): void {
    const acts = target !== undefined || (kind && ACTING.has(kind));
    if (!isGated(this.input) || !acts || owned || this.asked.has(toolCallId)) return;
    if (!this.queue || this.queue.isEnded || this.lostControl) return;
    if (name && this.harness.approvals?.innerTools.has(name)) return;
    this.stopTurn(
      `${this.config.label} ran a step without asking, so DROIDEX stopped this turn. Its own settings or this folder’s may turn hooks off.`,
    );
  }

  private stopTurn(why: string): void {
    this.lostControl = true;
    if (this.mapper) this.queue?.push(this.mapper.status(why));
    void this.interrupt().catch(() => this.close());
  }
}
