import { randomUUID } from 'node:crypto';
import {
  BOT_DEFAULT_NAME,
  type BotHomeSettings,
  type BotHomeSettingsRequest,
  type BotLogin,
  type ProviderReadiness,
} from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { SessionCreateCommand } from '../SessionLifecycle.js';
import { botToolSet } from './botMcpServer.js';
import {
  defaultModelOf,
  droidModelPool,
  isBotRoleEnabled,
  isLoginEnabled,
  labelForLogin,
  sameLogin,
  supportsEffort,
  type BotLoginCatalog,
} from './botRouter.js';
import type { BotHomeHost } from './BotRuntime.js';
import { admitHomeRequest, type BotHomeSettingsCommand, type BotService } from './BotService.js';
import { homeChanging, type BotHomeSegment, type BotRecord } from './botStore.js';

// Home settings (docs/internal/bot-architecture.md 4.12). A model or effort
// change is made on the active segment. Another harness or account opens a
// candidate beside the current Home, which stays Home, untouched, until one
// store write moves it.

/** One harness account as Home could run on it now. */
export interface HomeLoginStatus extends BotLoginCatalog {
  readiness: ProviderReadiness;
}

/** What the switch needs to know of Home's own turns. */
interface HomeTurns {
  /** Resolves once no delivery is being handed to Home. */
  handedOver: () => Promise<void>;
  /** Resolves once the running Home turn, if any, has ended in the store. */
  ended: () => Promise<void>;
  isStopped: () => boolean;
  /** The change settled, so held deliveries may go. */
  resume: () => void;
}

type HomeFields = BotHomeSettingsRequest['fields'];
type HomeChanges = BotHomeSettingsRequest['changes'];

interface HomeSettingsResult {
  requestId: string;
  fields: HomeFields;
  confirmed?: BotHomeSettings;
}

export function homeCommand(
  settings: BotHomeSettings,
  cwd: string,
  title: string,
): SessionCreateCommand {
  const { login, modelId, reasoningEffort } = settings;
  return {
    type: 'session.create',
    clientRef: 'bot-home',
    title,
    goal: '',
    cwd,
    sessionPurpose: 'bot',
    provider: login.provider,
    ...(login.droidProfile && { droidProfile: login.droidProfile }),
    modelId,
    ...(reasoningEffort && { reasoningEffort }),
    interactionMode: 'auto',
    autonomy: 'medium',
  };
}

export function newHomeSegment(login: BotLogin, appSessionId: string = randomUUID()) {
  return {
    appSessionId,
    login,
    botTools: botToolSet('home'),
    startedAt: Date.now(),
  } satisfies BotHomeSegment;
}

/**
 * The settings the changes ask for. A new model or account starts at its
 * default effort unless the request names one the model offers; an effort it
 * does not offer is refused alone.
 */
function resolveTarget(
  current: BotHomeSettings | undefined,
  login: BotLogin,
  changes: HomeChanges,
  catalog: BotLoginCatalog,
): { target: BotHomeSettings; effortRefused?: string } {
  const stays = current !== undefined && sameLogin(login, current.login);
  const modelId = changes.modelId ?? (stays ? current.modelId : undefined);
  const model = modelId ? catalog.models.find(({ id }) => id === modelId) : defaultModelOf(catalog);
  const label = labelForLogin(login, false);
  if (!model) {
    throw new Error(
      modelId ? `${label} does not offer ${modelId}.` : `${label} has no models available.`,
    );
  }
  const asked = changes.reasoningEffort;
  const keepsEffort = stays && model.id === current.modelId && asked !== null;
  const unchanged = keepsEffort ? current.reasoningEffort : model.defaultReasoningEffort;
  const refused = asked && !supportsEffort(model, asked);
  const reasoningEffort = asked && !refused ? asked : unchanged;
  return {
    target: { login, modelId: model.id, ...(reasoningEffort && { reasoningEffort }) },
    ...(refused && { effortRefused: `${model.displayName} does not offer ${asked} reasoning.` }),
  };
}

function fieldsOf(changes: HomeChanges, state: NonNullable<HomeFields['login']>): HomeFields {
  return {
    ...(changes.login && { login: state }),
    ...(changes.modelId !== undefined && { modelId: state }),
    ...(changes.reasoningEffort !== undefined && { reasoningEffort: state }),
  };
}

export class BotHomeSwitch {
  /** A segment opened beside Home. It serves Home's tools, which refuse to act until it is active. */
  private candidate?: string;

  constructor(
    private readonly service: BotService,
    private readonly host: BotHomeHost,
    private readonly turns: HomeTurns,
  ) {}

  isCandidate(appSessionId: string): boolean {
    return this.candidate === appSessionId;
  }

  /**
   * `bot.home.updateSettings`: replies once the request is recorded. Fields
   * still pending settle in later store commits.
   */
  async update(command: BotHomeSettingsCommand): Promise<HomeSettingsResult> {
    const bot = this.service.readRecord();
    if (admitHomeRequest(bot.home, command)) {
      const { target, fields } = await this.plan(bot, command.changes);
      const moves = target && !this.staysOn(bot, target.login);
      const started = await this.service.startHomeRequest(
        command,
        fields,
        moves ? target : undefined,
      );
      if (started && target && Object.values(fields).some(({ state }) => state === 'pending')) {
        this.run(command.requestId, () =>
          moves
            ? this.replace(command.requestId, target, command.interrupt)
            : this.applyInPlace(command.requestId, target, command.interrupt),
        );
      }
    }
    return this.service.peek(({ home }) => ({
      requestId: command.requestId,
      fields: structuredClone(home.request?.fields ?? {}),
      ...(home.settings && { confirmed: structuredClone(home.settings) }),
    }));
  }

  /**
   * At boot. A replacement cut short never took effect, so the old Home
   * stands. An in-place change may have reached the harness before the store,
   * so it is applied again.
   */
  async recover(): Promise<void> {
    const bot = this.service.readRecord();
    const { request, switching } = bot.home;
    if (!request || !homeChanging(bot.home)) return;
    if (switching) {
      await this.service.rejectHomeSettings(
        request.requestId,
        'DROIDEX restarted before the new Home was ready.',
      );
      return;
    }
    this.run(request.requestId, async () => {
      const { target } = await this.target(bot, request.changes);
      await this.applyInPlace(request.requestId, target);
    });
  }

  /** Before Home opens or takes a turn: gives it a segment that can open. False while a change is applied. */
  async prepareSegment(): Promise<boolean> {
    if (this.service.peek(({ home }) => homeChanging(home))) return false;
    await this.renewIfUnopenable();
    return true;
  }

  /**
   * Gives Home a fresh segment on the same settings when its closed one cannot
   * resume: its tools changed with an update, or it never had a turn, which a
   * harness does not save.
   */
  private async renewIfUnopenable(): Promise<void> {
    const { active, handoffTo } = this.service.peek(({ home, segments, handoffTo }) => ({
      active: segments.find(({ appSessionId }) => appSessionId === home.activeAppSessionId),
      handoffTo,
    }));
    if (!active || this.host.isLive(active.appSessionId)) return;
    const outdated = active.botTools !== botToolSet('home');
    const unheard = handoffTo === active.appSessionId && this.host.exists(handoffTo);
    if (!outdated && !unheard) return;
    await this.service.renewHomeSegment(active.appSessionId, newHomeSegment(active.login));
  }

  private staysOn({ home }: BotRecord, login: BotLogin): boolean {
    return home.settings !== undefined && sameLogin(login, home.settings.login);
  }

  private async plan(
    bot: BotRecord,
    changes: HomeChanges,
  ): Promise<{ fields: HomeFields; target?: BotHomeSettings }> {
    try {
      const { target, effortRefused } = await this.target(bot, changes);
      const fields = fieldsOf(changes, { state: 'pending' });
      if (effortRefused) fields.reasoningEffort = { state: 'rejected', reason: effortRefused };
      return { fields, target };
    } catch (error) {
      return { fields: fieldsOf(changes, { state: 'rejected', reason: errMsg(error) }) };
    }
  }

  private async target(bot: BotRecord, changes: HomeChanges) {
    const login = changes.login ?? bot.home.settings?.login;
    if (!login) throw new Error('Choose a harness for Home first.');
    const label = labelForLogin(login, false);
    const status = await this.host.loginStatus(login);
    if (status?.readiness !== 'ready') throw new Error(`${label} is not ready or not signed in.`);
    const resolved = resolveTarget(bot.home.settings, login, changes, status);
    if (!this.staysOn(bot, login)) {
      this.requireAllowed(login);
      if (!(await this.host.canRunHome(login.provider))) {
        throw new Error(`${label} cannot run Bot yet. Check its sign-in and version.`);
      }
      const model = status.models.find(({ id }) => id === resolved.target.modelId);
      const pool =
        login.provider === 'droid' && model
          ? droidModelPool(model, status.defaultCoreModelId)
          : 'standard';
      if (await this.service.isExhausted(login, pool)) {
        throw new Error(`${label} has no quota left for this model right now.`);
      }
    }
    return resolved;
  }

  /** The harness is proven for Home, and the user has not turned this account off for Bot. */
  private requireAllowed(login: BotLogin): void {
    this.service.peek(({ delegation }) => {
      const role = isBotRoleEnabled(login.provider, 'home', delegation);
      if (!role.enabled) throw new Error(role.reason);
      if (!isLoginEnabled(login, delegation)) {
        throw new Error(`${labelForLogin(login, false)} is turned off in Delegation.`);
      }
    });
  }

  /** Applies a recorded request in the background and settles it as rejected if it fails. */
  private run(requestId: string, apply: () => Promise<void>): void {
    apply()
      .catch(async (error: unknown) => {
        // What a shutdown cut short is settled at the next boot.
        if (this.turns.isStopped()) return;
        await this.service.rejectHomeSettings(requestId, errMsg(error));
      })
      .catch((error: unknown) => {
        console.error('Bot could not settle a Home settings change', error);
      })
      .finally(() => {
        this.turns.resume();
      });
  }

  private async applyInPlace(
    requestId: string,
    target: BotHomeSettings,
    interrupt = false,
  ): Promise<void> {
    await this.turns.handedOver();
    await this.renewIfUnopenable();
    const segment = this.service.peek(({ home }) => home.activeAppSessionId);
    // A segment with no session yet opens on the settings confirmed here.
    if (segment !== undefined && this.host.exists(segment)) {
      if (interrupt) await this.interruptTurn(segment);
      // The change is acknowledged by the running harness, never only remembered for it.
      if (!this.host.isLive(segment)) await this.host.resume(segment);
      if (!this.host.isLive(segment))
        throw new Error('Home could not open to change its settings.');
      const { modelId, reasoningEffort = null } = target;
      if (!(await this.host.updateSettings(segment, { modelId, reasoningEffort }))) {
        throw new Error('Home closed while its settings were changing. Try again.');
      }
    }
    await this.service.confirmHomeSettings(requestId, target);
  }

  private async replace(
    requestId: string,
    target: BotHomeSettings,
    interrupt = false,
  ): Promise<void> {
    const previous = this.service.peek(({ home }) => home.activeAppSessionId);
    try {
      let segment = await this.openCandidate(target);
      await this.turns.handedOver();
      const interrupted =
        interrupt && previous !== undefined && (await this.interruptTurn(previous));
      await this.turns.ended();
      // A long turn can outlast the idle candidate's runtime.
      if (!this.host.isLive(segment.appSessionId)) segment = await this.openCandidate(target);
      await this.service.commitHomeSwitch(
        { requestId, replaces: previous, segment, settings: target, interrupted },
        () => {
          if (this.turns.isStopped()) throw new Error('Bot is shutting down.');
          if (!this.host.isLive(segment.appSessionId)) throw new Error('The new Home closed.');
          this.requireAllowed(target.login);
        },
      );
    } catch (error) {
      if (this.candidate !== undefined) this.close(this.candidate);
      throw error;
    } finally {
      this.candidate = undefined;
    }
    // Closed even if not live: it may still be resuming.
    if (previous !== undefined) this.close(previous);
  }

  /** Opens a segment idle: it has Home's full tools and guidance, but no turn and no authority. */
  private async openCandidate(settings: BotHomeSettings): Promise<BotHomeSegment> {
    const segment = newHomeSegment(settings.login);
    const { appSessionId, botTools } = segment;
    this.candidate = appSessionId;
    const release = this.host.reserve(appSessionId);
    try {
      const title = this.service.peek(({ profile }) => profile.name) ?? BOT_DEFAULT_NAME;
      const command = homeCommand(settings, await this.host.homeFolder(), title);
      if (!(await this.host.create(command, appSessionId, { botTools }))) {
        throw new Error('DROIDEX has too many chats open to start another. Close one and retry.');
      }
    } finally {
      release();
    }
    if (!this.host.isLive(appSessionId)) {
      throw new Error(`${labelForLogin(settings.login, false)} could not open a new Home.`);
    }
    return segment;
  }

  private async interruptTurn(segment: string): Promise<boolean> {
    if (!this.service.peek(({ home }) => home.busy)) return false;
    await this.host.interrupt(segment);
    return true;
  }

  /** Not awaited: a runtime slow to close holds nothing up, and it can no longer act for Bot. */
  private close(segment: string): void {
    this.host.stop(segment).catch((error: unknown) => {
      console.error('Bot could not close a Home session', error);
    });
  }
}
