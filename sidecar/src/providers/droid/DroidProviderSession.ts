import { randomUUID } from 'node:crypto';
import {
  factoryReasoningEffort,
  mapAutonomy,
  mapInteractionMode,
  type FactoryRuntime,
  type FactorySession,
} from '../../DroidRuntime.js';
import {
  extractNotification,
  normalizeStreamEvent,
  type HarnessModelSwitch,
  type NormalizedEvent,
} from '../../normalize.js';
import type {
  Autonomy,
  ReasoningEffort,
  SessionInteractionMode,
  ProviderMention,
  DroidProfile,
} from '@droidex/protocol';
import { normalizeAutonomy } from '../../values.js';
import { AUTONOMY_LEVELS, SessionAutonomy } from '../sessionAutonomy.js';
import { DroidVisuals } from '../../droidVisuals.js';
import { errMsg } from '../../errors.js';
import { hotPathMetrics } from '../../telemetry/hotPathMetrics.js';
import {
  buildDroidTurnMedia,
  promptWithTurnAttachments,
  type TurnAttachment,
} from '../turnAttachments.js';

import type {
  ProviderModelSettings,
  ProviderProcess,
  CanSend,
  ProviderSession,
  SteerOutcome,
} from '../session.js';
import { UsageLimitError } from '../usageLimit.js';
import { droidErrorDetails, droidSessionNotice } from './droidErrors.js';
import {
  DroidBackgroundProcesses,
  killDroidBackgroundProcess,
} from './droidBackgroundProcesses.js';
import { factoryRefusalLimit, readFactoryUsage } from './factoryUsage.js';
import { requireAltDroidModel } from './droidModels.js';

type DroidProcessRuntime = Pick<
  FactoryRuntime,
  | 'processIdOf'
  | 'isProcessAlive'
  | 'onProcessExit'
  | 'factoryApiKey'
  | 'steer'
  | 'withdrawSteer'
  | 'streamTurn'
  | 'observeNotification'
  | 'interruptTurn'
  | 'stopTurn'
>;

// The turn settles only once the billing read behind its refusal has answered.
const REFUSAL_READ_TIMEOUT_MS = 10_000;
const NATIVE_AUTONOMY_LEVELS = AUTONOMY_LEVELS.map(mapAutonomy);

export class DroidProviderSession implements ProviderSession {
  readonly provider = 'droid' as const;
  // The model the CLI runs as far as this session knows: the one it opened
  // on, then each one DROIDEX set, then each one Droid switched to itself.
  private modelId: string | undefined;
  private modelWritesInFlight = 0;
  // Droid's own switch, held only until the notice that follows its settings
  // echo, which says whether the usage limit caused it.
  private pendingSwitch: HarnessModelSwitch | undefined;
  // The refusal Droid gave this turn, if any.
  private limitDetail: string | undefined;
  // The servers Droid could not start, held until a turn can report them.
  private failedMcpServers: string[] | undefined;
  private readonly stopListening: () => void;
  private readonly permissions: SessionAutonomy;
  private readonly backgroundProcesses: DroidBackgroundProcesses;
  private retired = false;
  private closePromise?: Promise<void>;
  private resolveClosed: (error?: Error) => void = () => undefined;
  readonly closed = new Promise<Error | undefined>((resolve) => {
    this.resolveClosed = (error) => {
      this.retired = true;
      resolve(error);
    };
  });
  private nativeAutonomy: FactorySession['initResult']['settings']['autonomyLevel'];
  private autoFix = false;

  private get targetAutonomy() {
    const level = this.permissions.latestAutonomy;
    // A step Droid runs without asking never reaches DROIDEX's own review. At
    // medium that is any command the model itself rates as medium risk.
    return mapAutonomy(
      this.gated || (this.autoFix && (level === 'high' || level === 'bypass')) ? 'off' : level,
    );
  }

  constructor(
    // Primary-session events are stamped with DROIDEX's identity, not the
    // provider's: after a compaction swap the two no longer match.
    private readonly appSessionId: string,
    readonly droid: FactorySession,
    private readonly runtime: DroidProcessRuntime,
    autonomy: Autonomy = 'off',
    private readonly droidProfile?: DroidProfile,
    /** Whether DROIDEX decides this session's steps, whatever autonomy it shows. */
    private readonly gated = false,
  ) {
    this.nativeAutonomy = droid.initResult.settings.autonomyLevel;
    this.permissions = new SessionAutonomy(autonomy, {
      write: async () => {
        const level = this.permissions.latestAutonomy;
        const autonomyLevel = this.targetAutonomy;
        await this.droid.updateSettings({ autonomyLevel });
        this.permissions.requireOpen();
        this.nativeAutonomy = autonomyLevel;
        return level;
      },
      isApplied: () => this.nativeAutonomy === this.targetAutonomy,
      isUnsafe: () =>
        this.nativeAutonomy === undefined ||
        NATIVE_AUTONOMY_LEVELS.indexOf(this.nativeAutonomy) >
          NATIVE_AUTONOMY_LEVELS.indexOf(this.targetAutonomy),
      interrupt: () => this.interrupt(),
      close: async () => {
        // Ordinary closes belong to lifecycle or compaction; forced retirement
        // must also notify lifecycle so it releases this dead runtime.
        this.retired = true;
        const closing = this.close();
        this.resolveClosed();
        await closing;
      },
      requireOpen: () => {
        if (this.retired) throw new Error('This Droid session is closed.');
      },
    });
    if (this.nativeAutonomy !== this.targetAutonomy)
      this.permissions.confirm(normalizeAutonomy(this.nativeAutonomy) ?? 'off');
    this.modelId = droid.initResult.settings.modelId;
    this.backgroundProcesses = new DroidBackgroundProcesses(
      droid.initResult.backgroundProcesses,
      killDroidBackgroundProcess(droid),
    );
    // Listened to for the session's life: a switch Droid reports between turns
    // is still the model the next turn runs on.
    this.stopListening = droid.onNotification((note) => {
      this.runtime.observeNotification(droid, note);
      if (this.backgroundProcesses.observeNotification(note)) return;
      const notice = droidSessionNotice(extractNotification(note));
      switch (notice?.kind) {
        case 'model': {
          const next = this.observeModel(notice.modelId, notice.reasoningEffort);
          if (next)
            this.pendingSwitch = this.pendingSwitch
              ? { ...next, from: this.pendingSwitch.from }
              : next;
          return;
        }
        case 'core_fallback':
          if (this.pendingSwitch) this.pendingSwitch.cause = 'usage_limit';
          return;
        case 'usage_limit':
          this.limitDetail = notice.detail;
          return;
        case 'mcp':
          this.failedMcpServers = notice.failed;
      }
    });
    // A process that ends on its own takes every later request with it, so
    // lifecycle must release this runtime and reopen the chat on its next send.
    // Daemon inactivity cleanup is expected housekeeping while idle, so it
    // releases silently instead of surfacing an error row or toast.
    runtime.onProcessExit(droid, (error, cleanExit) => {
      this.backgroundProcesses.close();
      if (!this.closePromise) {
        this.resolveClosed(
          cleanExit
            ? undefined
            : new Error(`${error.message}. The chat reopens with your next message.`),
        );
      }
    });
  }

  get providerSessionId(): string {
    return this.droid.sessionId;
  }

  get process(): { pid: number; isAlive(): boolean } | undefined {
    const pid = this.runtime.processIdOf(this.droid);
    if (pid === undefined) return undefined;
    return { pid, isAlive: () => this.runtime.isProcessAlive(this.droid) };
  }

  // Shared-daemon Droid sessions cannot expose the daemon PID itself as a
  // session root without risking killing other chats; expose each session's
  // daemon-tracked background work processes instead.
  onProcessRootsChanged(listener: (roots: readonly ProviderProcess[]) => void): () => void {
    return this.backgroundProcesses.onRootsChanged(listener);
  }

  async *stream(
    prompt: string,
    _mentions?: ProviderMention[],
    autoFix = false,
    canSend?: CanSend,
    attachments?: readonly TurnAttachment[],
  ): AsyncGenerator<NormalizedEvent, void, undefined> {
    // Full access skips the daemon callback. Clamp the native target, not the chat selection.
    this.autoFix = autoFix;
    let completed = false;
    try {
      try {
        while (!this.permissions.isApplied) await this.permissions.synchronize();
      } catch (error) {
        if (canSend && !canSend()) return;
        throw error;
      }
      if (canSend && !canSend()) return;
      this.permissions.requireOpen();
      // The raw listener hears each notification before the stream yields it, so
      // by the event after a settings echo the notice explaining the switch, if
      // any, has been read. The chat follows the switch from there, or as the
      // turn ends however it ends.
      this.limitDetail = undefined;
      const turnId = randomUUID();
      const effectivePrompt = promptWithTurnAttachments(prompt, attachments);
      const media = buildDroidTurnMedia(attachments);
      for (const notice of media.notices) {
        yield {
          transcript: {
            id: randomUUID(),
            appSessionId: this.appSessionId,
            sourceSessionId: this.appSessionId,
            role: 'primary',
            ts: Date.now(),
            kind: 'status',
            text: notice,
          },
        };
      }
      const visuals = new DroidVisuals();
      try {
        for await (const event of this.runtime.streamTurn(this.droid, effectivePrompt, {
          includePartialMessages: true,
          turnId,
          ...(media.images.length > 0 ? { images: media.images } : {}),
          ...(media.files.length > 0 ? { files: media.files } : {}),
        })) {
          if (this.pendingSwitch && event.type !== 'settings_updated')
            yield this.reportSwitch(this.pendingSwitch);
          if (this.failedMcpServers) {
            yield { failedMcpServers: this.failedMcpServers };
            this.failedMcpServers = undefined;
          }
          // Droid can stream the refusal as an error and still end the turn
          // with a result.
          if (event.type === 'error' && droidErrorDetails(event.message).errorKind)
            this.limitDetail ??= event.message;
          // Droid adds the prompt to its conversation, under the turn's id, only once it takes it up.
          if (event.type === 'user' && event.message.id === turnId) yield { promptTaken: true };
          const normalizeStartedAt = performance.now();
          const normalized = normalizeStreamEvent(
            this.appSessionId,
            this.appSessionId,
            'primary',
            event,
          );
          hotPathMetrics.recordNormalize(performance.now() - normalizeStartedAt);
          if (normalized) yield* visuals.translate(normalized);
        }
      } catch (error) {
        if (this.pendingSwitch) yield this.reportSwitch(this.pendingSwitch);
        const message = errMsg(error);
        // A limit notice already proved the refusal; a later error does not undo it.
        if (!droidErrorDetails(message).errorKind && this.limitDetail === undefined) throw error;
        this.limitDetail ??= message;
      }
      if (this.pendingSwitch) yield this.reportSwitch(this.pendingSwitch);
      // A turn refused on the limit can still end in a successful result; only
      // the notice or the streamed error says it was refused.
      if (this.limitDetail !== undefined) throw await this.usageLimitError(this.limitDetail);
      completed = true;
    } finally {
      this.autoFix = false;
      if (autoFix && !this.retired && !this.closePromise) {
        await this.permissions.synchronize().catch((error: unknown) => {
          if (this.retired || this.closePromise) return;
          if (completed) throw error;
          console.warn('Droid Auto-fix permission restoration failed:', errMsg(error));
        });
      }
    }
  }

  private reportSwitch(harnessModelSwitch: HarnessModelSwitch): NormalizedEvent {
    this.pendingSwitch = undefined;
    return { harnessModelSwitch };
  }

  // Droid's refusal names no reset. With a Factory key, one billing read says
  // when the spent window resets and whether the other pool has room; without
  // a key, or when that read fails, the refusal stands as Droid worded it.
  private async usageLimitError(message: string): Promise<UsageLimitError> {
    const apiKey = this.runtime.factoryApiKey(this.droid);
    if (!apiKey) return new UsageLimitError(message);
    try {
      const { meters } = await readFactoryUsage(
        apiKey,
        AbortSignal.timeout(REFUSAL_READ_TIMEOUT_MS),
      );
      return new UsageLimitError(message, factoryRefusalLimit(meters, Date.now()));
    } catch {
      return new UsageLimitError(message);
    }
  }

  // A settings echo naming another model is Droid's own switch, unless a model
  // write of ours is in flight: its echo, or a switch crossing it, cannot be
  // told apart, and the write decides the model either way.
  private observeModel(
    modelId: string,
    reasoningEffort: ReasoningEffort | undefined,
  ): HarnessModelSwitch | undefined {
    const from = this.modelId;
    if (this.modelWritesInFlight > 0 || modelId === from) return undefined;
    this.modelId = modelId;
    if (!from) return undefined;
    return { from, to: modelId, cause: 'harness', ...(reasoningEffort ? { reasoningEffort } : {}) };
  }

  setAutonomy(autonomy: Autonomy): Promise<void> {
    return this.permissions.set(autonomy);
  }

  async rename(title: string): Promise<void> {
    await this.droid.renameSession({ title });
  }

  get autonomy(): Autonomy {
    return this.permissions.selection;
  }

  get isClosed(): boolean {
    return this.retired;
  }

  async setModel({ modelId, reasoningEffort }: ProviderModelSettings): Promise<void> {
    if (this.droidProfile && modelId) requireAltDroidModel(this.droid, modelId, this.droidProfile);
    // Spec-mode turns run on specModeModelId, so it stays in lockstep with the
    // chat's single visible model.
    // Every Droid model publishes its levels, so a cleared effort never
    // arrives here in practice; Droid keeps its own when it does.
    const next = {
      ...(modelId ? { modelId, specModeModelId: modelId } : {}),
      ...(reasoningEffort
        ? {
            reasoningEffort: factoryReasoningEffort(reasoningEffort),
            specModeReasoningEffort: factoryReasoningEffort(reasoningEffort),
          }
        : {}),
    };
    if (Object.keys(next).length === 0) return;
    if (!modelId) {
      await this.droid.updateSettings(next);
      // A switch still to be reported must not carry back the effort replaced here.
      if (this.pendingSwitch && reasoningEffort)
        this.pendingSwitch.reasoningEffort = reasoningEffort;
      return;
    }
    // The user's pick replaces any switch Droid made before it, unless the
    // pick is refused.
    const previous = { modelId: this.modelId, pendingSwitch: this.pendingSwitch };
    this.modelId = modelId;
    this.pendingSwitch = undefined;
    this.modelWritesInFlight += 1;
    try {
      await this.droid.updateSettings(next);
    } catch (error) {
      ({ modelId: this.modelId, pendingSwitch: this.pendingSwitch } = previous);
      throw error;
    } finally {
      this.modelWritesInFlight -= 1;
    }
  }

  // Spec has an entry point of its own; the daemon takes the other modes as a
  // plain setting.
  async setInteractionMode(mode: SessionInteractionMode): Promise<void> {
    if (mode === 'spec') {
      await this.droid.enterSpecMode();
      return;
    }
    await this.droid.updateSettings({ interactionMode: mapInteractionMode(mode) });
  }

  interrupt(): Promise<void> {
    return this.runtime.interruptTurn(this.droid);
  }

  steer(
    text: string,
    _mentions: ProviderMention[] | undefined,
    steerId: string,
    attachments?: readonly TurnAttachment[],
  ): Promise<SteerOutcome> {
    return this.runtime.steer(
      this.droid,
      promptWithTurnAttachments(text, attachments),
      steerId,
      buildDroidTurnMedia(attachments).images,
    );
  }

  withdrawSteer(steerId: string): Promise<boolean> {
    return this.runtime.withdrawSteer(this.droid, steerId);
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.permissions.stop();
    this.runtime.stopTurn(this.droid);
    this.stopListening();
    this.closePromise = this.droid
      .close()
      .then(() => {
        this.backgroundProcesses.close();
      })
      .catch((error: unknown) => {
        this.closePromise = undefined;
        throw error;
      });
    return this.closePromise;
  }
}

// The Droid-only parts of the session layer (context stats, compaction, spec
// mode, rewind, child sessions) drive the SDK session directly. A session on
// another provider has none, which is what makes those features Droid-only.
export function droidSessionOf(session: ProviderSession): FactorySession | undefined {
  return session instanceof DroidProviderSession ? session.droid : undefined;
}

export function requireDroidSession(session: ProviderSession): FactorySession {
  const droid = droidSessionOf(session);
  if (!droid) {
    throw new Error(`This is not supported for sessions on the ${session.provider} provider.`);
  }
  return droid;
}
