import { randomUUID } from 'node:crypto';
import {
  BOT_DEFAULT_NAME,
  type BotHomeSettings,
  type BotHomeSettingsRequest,
  type BotLogin,
  type ProviderReadiness,
} from '@droidex/protocol';
import { errMsg } from '../errors.js';
import { pathWithin } from '../filesystemPaths.js';
import type { SessionCreateCommand } from '../SessionLifecycle.js';
import { botToolSet } from './botMcpServer.js';
import { HOME_AUTONOMY, isLoginEnabled, NO_HOME_HERE, runsHome, sameLogin } from './botRoles.js';
import {
  defaultModelOf,
  droidModelPool,
  labelForLogin,
  supportsEffort,
  type BotLoginAvailability,
} from './botRouter.js';
import type { BotHomeHost } from './BotRuntime.js';
import {
  admitHomeRequest,
  type BotDroidPool,
  type BotHomeSettingsCommand,
  type BotService,
} from './BotService.js';
import {
  homeChanging,
  isActiveChildIntent,
  isOpenCommitment,
  type BotHomeSegment,
  type BotRecord,
} from './botStore.js';

// Home settings (docs/internal/bot-architecture.md 4.12). A model or effort
// change is made on the active segment. Another harness or account opens a
// candidate beside the current Home, which stays Home, untouched, until one
// store write moves it. A new name moves the folder Home works in.

const RETRY_MS = 5_000;
/** How long a candidate may take to finish starting before the switch gives up on it. */
const CANDIDATE_READY_MS = 60_000;

/** One harness account as Home could run on it now. */
export interface HomeLoginStatus extends BotLoginAvailability {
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
  /** A segment's runtime closed for good. */
  closed: (appSessionId: string) => void;
}

type HomeFields = BotHomeSettingsRequest['fields'];
type HomeChanges = BotHomeSettingsRequest['changes'];

type HomeRequest = Pick<BotHomeSettingsCommand, 'requestId' | 'changes' | 'interrupt'>;

interface HomeSettingsResult {
  requestId: string;
  fields: HomeFields;
  confirmed?: BotHomeSettings;
}

export function homeCommand(
  settings: BotHomeSettings,
  { profile, homeFolder }: Pick<BotRecord, 'profile' | 'homeFolder'>,
): SessionCreateCommand {
  if (homeFolder === undefined) throw new Error('Bot could not make its own folder.');
  const { login, modelId, reasoningEffort } = settings;
  return {
    type: 'session.create',
    clientRef: 'bot-home',
    title: profile.name ?? BOT_DEFAULT_NAME,
    goal: '',
    cwd: homeFolder,
    sessionPurpose: 'bot',
    provider: login.provider,
    ...(login.droidProfile && { droidProfile: login.droidProfile }),
    modelId,
    ...(reasoningEffort && { reasoningEffort }),
    interactionMode: 'auto',
    autonomy: HOME_AUTONOMY,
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
 * The Droid pool a turn on these settings draws on, or undefined while the
 * model is not listed. An Alt account lists its models only while a chat is
 * open on it; a shared model has one tier on every account, so Main's list
 * answers for it until then.
 */
export async function homeModelPool(
  host: Pick<BotHomeHost, 'loginStatus'>,
  { login, modelId }: BotHomeSettings,
): Promise<BotDroidPool | undefined> {
  if (login.provider !== 'droid') return 'standard';
  const logins: BotLogin[] = login.droidProfile ? [login, { provider: 'droid' }] : [login];
  for (const source of logins) {
    const status = await host.loginStatus(source);
    const model = status?.models.find(({ id }) => id === modelId);
    if (model) return droidModelPool(model, status?.defaultCoreModelId);
  }
  return undefined;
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
  catalog: BotLoginAvailability,
): { target: BotHomeSettings; effortRefused?: string } {
  const stays = current !== undefined && sameLogin(login, current.login);
  const modelId = changes.modelId ?? (stays ? current.modelId : undefined);
  if (login.droidProfile && catalog.models.length === 0) {
    return { target: unlistedTarget(current, login, changes, modelId ?? catalog.defaultModelId) };
  }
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

/** An Alt account's choice before its models are known. `checkListed` settles it once they are. */
function unlistedTarget(
  current: BotHomeSettings | undefined,
  login: BotLogin,
  { reasoningEffort: asked }: HomeChanges,
  modelId: string | undefined,
): BotHomeSettings {
  if (!modelId) throw new Error(`Choose a model for ${labelForLogin(login, false)}.`);
  const keepsEffort =
    asked === undefined &&
    current !== undefined &&
    sameLogin(login, current.login) &&
    modelId === current.modelId;
  const reasoningEffort = keepsEffort ? current.reasoningEffort : asked;
  return { login, modelId, ...(reasoningEffort && { reasoningEffort }) };
}

function fieldsOf(changes: HomeChanges, state: NonNullable<HomeFields['login']>): HomeFields {
  return {
    ...(changes.login && { login: state }),
    ...(changes.modelId !== undefined && { modelId: state }),
    ...(changes.reasoningEffort !== undefined && { reasoningEffort: state }),
  };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

/** Whether a child still has work to do in `folder`, which cannot move under it. */
function hasWorkIn({ intents, commitments }: Readonly<BotRecord>, folder: string): boolean {
  const open = commitments.filter(isOpenCommitment).map(({ commitmentId }) => commitmentId);
  return intents.some(
    (intent) =>
      intent.child !== undefined &&
      isActiveChildIntent(intent) &&
      open.includes(intent.child.commitmentId) &&
      pathWithin(folder, intent.child.workspace.cwd),
  );
}

export class BotHomeSwitch {
  /** A segment opened beside Home. It serves Home's tools, which refuse to act until it is active. */
  private candidate?: string;
  /** The segment whose live settings may differ from the confirmed ones, until the change settles. */
  private unconfirmed?: string;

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
    if (admitHomeRequest(bot, command)) {
      const { target, fields } = await this.plan(bot, command.changes);
      const moves = target && !this.staysOn(bot, target.login);
      const started = await this.service.startHomeRequest(
        command,
        fields,
        moves ? target : undefined,
      );
      if (started && target && Object.values(fields).some(({ state }) => state === 'pending')) {
        this.run(command.requestId, () =>
          moves ? this.replace(command, target) : this.applyInPlace(command, target),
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
    await this.placeHome();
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
    const { activeAppSessionId: segment } = bot.home;
    if (segment !== undefined && this.host.exists(segment)) this.unconfirmed = segment;
    this.run(request.requestId, async () => {
      const { target } = await this.target(bot, request.changes);
      await this.applyInPlace(request, target);
    });
  }

  /**
   * Before Home opens or takes a turn: gives it a segment that can open. False
   * while a change is applied, and until a saved switch is known to stand.
   */
  async prepareSegment(): Promise<boolean> {
    if (this.candidate !== undefined || this.service.peek(({ home }) => homeChanging(home))) {
      return false;
    }
    await this.renewIfUnopenable();
    return true;
  }

  /**
   * Gives Home a fresh segment on the same settings when its closed one cannot
   * resume: its tools changed with an update, or it never had a turn, which a
   * harness does not save.
   */
  private async renewIfUnopenable(): Promise<void> {
    const { active, neverHeard } = this.service.peek((bot) => ({
      active: bot.segments.find(({ appSessionId }) => appSessionId === bot.home.activeAppSessionId),
      // The first Home replaced nothing, so only the user's own messages tell.
      neverHeard:
        bot.handoffTo === bot.home.activeAppSessionId || bot.lastUserMessageId === undefined,
    }));
    if (!active || this.host.isLive(active.appSessionId)) return;
    const outdated = active.botTools !== botToolSet('home');
    if (!outdated && !(neverHeard && this.host.exists(active.appSessionId))) return;
    await this.service.renewHomeSegment(active.appSessionId, newHomeSegment(active.login));
    if (this.activeSegment() !== active.appSessionId) this.close(active.appSessionId);
  }

  /**
   * Between Home's turns: gives Home its folder, and moves it when Bot's name
   * changed. A harness finds a conversation by the folder it started in, so an
   * opened segment cannot follow and a fresh one takes its place. A folder that
   * cannot move now stays, with Home in it, and is tried again before each turn.
   */
  async placeHome(): Promise<void> {
    const bot = this.service.peek((record) => record);
    const { homeFolder: current, segments, home } = bot;
    const active = segments.find(({ appSessionId }) => appSessionId === home.activeAppSessionId);
    if (home.busy || bot.delivery || (active && this.host.isWorking(active.appSessionId))) return;
    if (current !== undefined && hasWorkIn(bot, current)) return;
    const isOpened = active !== undefined && this.host.exists(active.appSessionId);
    try {
      const folder = await this.host.homeFolder(bot.profile.name ?? BOT_DEFAULT_NAME, current);
      if (folder === current) return;
      await this.service.placeHome(folder, isOpened ? newHomeSegment(active.login) : undefined);
      if (isOpened) this.close(active.appSessionId);
    } catch (error) {
      console.error('Bot could not give Home its folder', error);
    }
  }

  private activeSegment(): string | undefined {
    return this.service.peek(({ home }) => home.activeAppSessionId);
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
      if (model && (await this.service.isExhausted(login, pool))) {
        throw new Error(`${label} has no quota left for this model right now.`);
      }
    }
    return resolved;
  }

  /** Once a chat is open on an Alt account, its own model list decides what it was asked for. */
  private async checkListed(
    target: BotHomeSettings,
    changes: HomeChanges,
  ): Promise<BotHomeSettings> {
    if (!target.login.droidProfile) return target;
    const listed = await this.target(this.service.readRecord(), changes);
    if (listed.effortRefused && target.reasoningEffort === changes.reasoningEffort) {
      throw new Error(listed.effortRefused);
    }
    return listed.target;
  }

  /** Bot itself runs on the harness, and the user has not turned this account off for Bot. */
  private requireAllowed(login: BotLogin): void {
    this.service.peek(({ delegation }) => {
      if (!runsHome(login.provider)) throw new Error(NO_HOME_HERE);
      if (!isLoginEnabled(login, delegation)) {
        throw new Error(`${labelForLogin(login, false)} is turned off in Delegation.`);
      }
    });
  }

  /** Applies a recorded request in the background. One that fails is settled as rejected. */
  private run(requestId: string, apply: () => Promise<void>): void {
    void apply()
      .catch((error: unknown) =>
        this.persist('settle a Home settings change', () => this.reject(requestId, errMsg(error))),
      )
      .finally(() => {
        this.turns.resume();
      });
  }

  /** Repeats a step others wait on until it works. What a shutdown cuts short is settled at the next boot. */
  private async persist(step: string, attempt: () => Promise<void>): Promise<void> {
    while (!this.turns.isStopped()) {
      try {
        await attempt();
        return;
      } catch (error) {
        console.error(`Bot could not ${step}`, error);
      }
      await pause(RETRY_MS);
    }
  }

  /**
   * Reports the request rejected only once Home is back on its confirmed
   * settings: in place, or in a fresh segment when its session refuses them.
   */
  private async reject(requestId: string, reason: string): Promise<void> {
    const segment = this.unconfirmed;
    const settings = this.service.peek(({ home }) => home.settings);
    let replacement: BotHomeSegment | undefined;
    if (segment !== undefined && settings && !(await this.putBack(segment, settings))) {
      await this.turns.ended();
      replacement = newHomeSegment(settings.login);
    }
    if (this.turns.isStopped()) return;
    await this.service.rejectHomeSettings(requestId, reason, replacement);
    this.unconfirmed = undefined;
    if (replacement && segment !== undefined) this.close(segment);
  }

  private async putBack(segment: string, settings: BotHomeSettings): Promise<boolean> {
    try {
      return await this.applySettings(segment, settings);
    } catch (error) {
      console.error('Bot could not put Home back on its confirmed settings', error);
      return false;
    }
  }

  private applySettings(segment: string, settings: BotHomeSettings): Promise<boolean> {
    const { modelId, reasoningEffort } = settings;
    return this.host.updateSettings(segment, { modelId, reasoningEffort: reasoningEffort ?? null });
  }

  private async applyInPlace(
    { requestId, changes, interrupt }: HomeRequest,
    target: BotHomeSettings,
  ): Promise<void> {
    await this.turns.handedOver();
    await this.renewIfUnopenable();
    const segment = this.activeSegment();
    let settings = target;
    // A segment with no session yet opens on the settings confirmed here.
    if (segment !== undefined && this.host.exists(segment)) {
      if (interrupt) await this.interruptTurn(segment);
      // The change is acknowledged by the running harness, never only remembered for it.
      if (!this.host.isLive(segment)) await this.host.resume(segment);
      if (!this.host.isLive(segment))
        throw new Error('Home could not open to change its settings.');
      settings = await this.checkListed(target, changes);
      this.unconfirmed = segment;
      if (!(await this.applySettings(segment, settings))) {
        throw new Error('Home closed while its settings were changing. Try again.');
      }
    }
    await this.service.confirmHomeSettings(requestId, settings);
    this.unconfirmed = undefined;
  }

  private async replace(
    { requestId, changes, interrupt }: HomeRequest,
    target: BotHomeSettings,
  ): Promise<void> {
    // The hand-over under way may still move Home's folder, and its segment with it.
    await this.turns.handedOver();
    const previous = this.activeSegment();
    let interrupted = false;
    try {
      let { segment, settings } = await this.openCandidate(target, changes);
      const requireReady = () => {
        if (this.turns.isStopped()) throw new Error('Bot is shutting down.');
        if (!this.host.isLive(segment.appSessionId)) throw new Error('The new Home closed.');
        this.requireAllowed(target.login);
      };
      if (interrupt && previous !== undefined) {
        // Nothing is taken from the old Home for a candidate that already cannot replace it.
        requireReady();
        interrupted = await this.interruptTurn(previous);
      }
      await this.turns.ended();
      // A long turn can outlast the idle candidate's runtime.
      if (!this.host.isLive(segment.appSessionId)) {
        ({ segment, settings } = await this.openCandidate(target, changes));
      }
      await this.service.commitHomeSwitch(
        { requestId, replaces: previous, segment, settings, interrupted },
        requireReady,
      );
    } finally {
      const { candidate } = this;
      if (candidate !== undefined && candidate !== this.activeSegment()) {
        this.close(candidate);
        if (interrupted) await this.persist('wake the old Home', () => this.carryOn());
      }
      this.candidate = undefined;
    }
    // Closed even if not live: it may still be resuming.
    if (previous !== undefined && previous !== this.activeSegment()) this.close(previous);
  }

  /** The old Home's turn was stopped for a switch that failed, so it is told to finish the work. */
  private async carryOn(): Promise<void> {
    await this.service.queueInboxItem(
      {
        source: 'home',
        key: 'switch-failed',
        text: 'Your last turn was stopped to move you to another harness or account, but the move failed. Carry on with that work here.',
      },
      Date.now(),
    );
  }

  /**
   * Opens a segment idle: it has Home's full tools and guidance, but no turn
   * and no authority. A harness can register before it has finished starting,
   * so the candidate counts as open once it acknowledges its settings.
   */
  private async openCandidate(
    target: BotHomeSettings,
    changes: HomeChanges,
  ): Promise<{ segment: BotHomeSegment; settings: BotHomeSettings }> {
    if (this.candidate !== undefined) this.close(this.candidate);
    const segment = newHomeSegment(target.login);
    const { appSessionId, botTools } = segment;
    this.candidate = appSessionId;
    const release = this.host.reserve(appSessionId);
    try {
      const command = this.service.peek((bot) => homeCommand(target, bot));
      if (!(await this.host.create(command, appSessionId, { botTools }))) {
        throw new Error('DROIDEX has too many chats open to start another. Close one and retry.');
      }
    } finally {
      release();
    }
    const unopened = `${labelForLogin(target.login, false)} could not open a new Home.`;
    if (!this.host.isLive(appSessionId)) throw new Error(unopened);
    const settings = await this.checkListed(target, changes);
    const ready = await Promise.race([
      this.applySettings(appSessionId, settings),
      pause(CANDIDATE_READY_MS).then(() => false),
    ]);
    if (!ready) throw new Error(unopened);
    return { segment, settings };
  }

  private async interruptTurn(segment: string): Promise<boolean> {
    if (!this.service.peek(({ home }) => home.busy)) return false;
    await this.host.interrupt(segment);
    return true;
  }

  /** Not awaited: a runtime slow to close holds nothing up, and it can no longer act for Bot. */
  private close(segment: string): void {
    void this.persist('close a Home session', async () => {
      await this.host.stop(segment);
      this.turns.closed(segment);
    });
  }
}
