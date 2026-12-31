import { randomUUID } from 'node:crypto';
import {
  type BotHomeSettings,
  type BotHomeSettingsRequest,
  type BotLogin,
  type ModelInfo,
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
  botName,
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
    title: botName({ profile }),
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
 * The settings the changes ask for. Another account of the same harness keeps
 * Home's model and effort where it offers them. Otherwise a new model or
 * account starts at its default effort unless the request names one the model
 * offers; an effort it does not offer is refused alone.
 */
function resolveTarget(
  current: BotHomeSettings | undefined,
  login: BotLogin,
  changes: HomeChanges,
  catalog: BotLoginAvailability,
): { target: BotHomeSettings; model: ModelInfo; effortRefused?: string } {
  const offered = (modelId: string) => catalog.models.find(({ id }) => id === modelId);
  const before = current?.login.provider === login.provider ? current : undefined;
  const stays = before !== undefined && sameLogin(login, before.login);
  const modelId = changes.modelId ?? (stays ? before.modelId : undefined);
  const model = modelId
    ? offered(modelId)
    : ((before && offered(before.modelId)) ?? defaultModelOf(catalog));
  const label = labelForLogin(login, false);
  if (!model) {
    throw new Error(
      modelId ? `${label} does not offer ${modelId}.` : `${label} has no models available.`,
    );
  }
  const asked = changes.reasoningEffort;
  // Another account may offer the same model at fewer levels.
  const keepsEffort =
    asked !== null &&
    model.id === before?.modelId &&
    (stays || !before.reasoningEffort || supportsEffort(model, before.reasoningEffort));
  const unchanged = keepsEffort ? before.reasoningEffort : model.defaultReasoningEffort;
  const refused = asked && !supportsEffort(model, asked);
  const reasoningEffort = asked && !refused ? asked : unchanged;
  return {
    target: { login, modelId: model.id, ...(reasoningEffort && { reasoningEffort }) },
    model,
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
  /** An in-place change waits for the running turn, and has reached no session yet. */
  private waitsForTurn = false;

  constructor(
    private readonly service: BotService,
    private readonly host: BotHomeHost,
    private readonly turns: HomeTurns,
  ) {}

  /** Whether Home may restart: a waiting change then applies to its fresh segment. */
  canRestart(): boolean {
    return this.waitsForTurn || !this.service.peek(({ home }) => homeChanging(home));
  }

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
        'DROIDEX closed before the new settings were ready.',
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
    const isChanging = () =>
      this.candidate !== undefined || this.service.peek(({ home }) => homeChanging(home));
    if (isChanging()) return false;
    await this.renewIfUnopenable(isChanging);
    return !isChanging();
  }

  /**
   * Gives Home a fresh segment on the same settings when its closed one cannot
   * resume: its tools changed with an update, it never had a turn, which a
   * harness does not save, or its only turn was cut short before any answer.
   */
  private async renewIfUnopenable(yieldTo: () => boolean = () => false): Promise<void> {
    const state = await this.closedActiveState(yieldTo);
    if (!state) return;
    const { active, neverHeard } = state;
    const outdated = active.botTools !== botToolSet('home');
    const isEmpty = neverHeard || !this.host.isResumable(active.appSessionId);
    if (!outdated && !(isEmpty && this.host.exists(active.appSessionId))) return;
    await this.service.renewHomeSegment(active.appSessionId, newHomeSegment(active.login));
    if (this.activeSegment() !== active.appSessionId) this.close(active.appSessionId);
  }

  /** Reads the closed active segment, waiting for an in-flight close to finish indexing first. */
  private async closedActiveState(yieldTo: () => boolean) {
    const initial = this.activeState();
    if (!initial.active || this.host.isLive(initial.active.appSessionId)) return undefined;
    const closing = this.host.waitForPendingClose?.(initial.active.appSessionId);
    if (!closing) return { active: initial.active, neverHeard: initial.neverHeard };
    await closing;
    if (this.turns.isStopped() || yieldTo()) return undefined;
    const after = this.activeState();
    if (
      !after.active ||
      after.active.appSessionId !== initial.active.appSessionId ||
      this.host.isLive(after.active.appSessionId)
    ) {
      return undefined;
    }
    return { active: after.active, neverHeard: after.neverHeard };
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
      const folder = await this.host.homeFolder(botName(bot), current);
      if (folder === current) return;
      await this.service.placeHome(folder, isOpened ? newHomeSegment(active.login) : undefined);
      if (isOpened) this.close(active.appSessionId);
    } catch (error) {
      console.error('Bot could not give Home its folder', error);
    }
  }

  private activeState() {
    return this.service.peek((bot) => ({
      active: bot.segments.find(({ appSessionId }) => appSessionId === bot.home.activeAppSessionId),
      // The first Home replaced nothing, so only the user's own messages tell.
      neverHeard:
        bot.handoffTo === bot.home.activeAppSessionId || bot.lastUserMessageId === undefined,
    }));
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
    if (!login) throw new Error('Choose what it thinks with first.');
    const label = labelForLogin(login, false);
    const status = await this.readLogin(login);
    if (status?.readiness !== 'ready') {
      throw new Error(
        status?.message
          ? `${label} is unavailable: ${status.message}`
          : `${label} is not ready or not signed in.`,
      );
    }
    const resolved = resolveTarget(bot.home.settings, login, changes, status);
    if (!this.staysOn(bot, login)) {
      this.requireAllowed(login);
      if (!(await this.host.canRunHome(login.provider))) {
        throw new Error(`${label} cannot run Bot yet. Check its sign-in and version.`);
      }
      const pool =
        login.provider === 'droid'
          ? droidModelPool(resolved.model, status.defaultCoreModelId)
          : 'standard';
      if (await this.service.isExhausted(login, pool)) {
        throw new Error(`${label} has no quota left for this model right now.`);
      }
    }
    return resolved;
  }

  /**
   * What the account can run, before anything opens on it. Droid itself answers
   * for an Alt account: its saved default may name a model it does not have.
   */
  private readLogin(login: BotLogin): Promise<BotLoginAvailability | undefined> {
    return login.droidProfile
      ? this.host.readAltLogin(login.droidProfile)
      : this.host.loginStatus(login);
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
    { requestId, interrupt }: HomeRequest,
    settings: BotHomeSettings,
  ): Promise<void> {
    this.waitsForTurn = true;
    try {
      await this.turns.handedOver();
      const running = this.activeSegment();
      if (interrupt && running !== undefined) await this.interruptTurn(running);
      // What the old model is still writing belongs above the line that names the new one.
      if (this.service.peek(({ home }) => home.settings?.modelId) !== settings.modelId)
        await this.turns.ended();
    } finally {
      this.waitsForTurn = false;
    }
    // A restart allowed during the wait may still be saving the segment to change.
    await this.service.idle();
    if (this.turns.isStopped()) throw new Error('Bot is shutting down.');
    await this.renewIfUnopenable();
    if (this.turns.isStopped()) throw new Error('Bot is shutting down.');
    const segment = this.activeSegment();
    // A segment with no session yet opens on the settings confirmed here.
    if (segment !== undefined && this.host.exists(segment)) {
      // The change is acknowledged by the running harness, never only remembered for it.
      if (!this.host.isLive(segment)) await this.host.resume(segment);
      if (!this.host.isLive(segment)) throw new Error('It could not open to change its settings.');
      this.unconfirmed = segment;
      if (!(await this.applySettings(segment, settings))) {
        throw new Error('It closed while its settings were changing. Try again.');
      }
    }
    await this.service.confirmHomeSettings(requestId, settings);
    this.unconfirmed = undefined;
  }

  private async replace(
    { requestId, interrupt }: HomeRequest,
    settings: BotHomeSettings,
  ): Promise<void> {
    // The hand-over under way may still move Home's folder, and its segment with it.
    await this.turns.handedOver();
    const previous = this.activeSegment();
    let interrupted = false;
    try {
      let segment = await this.openCandidate(settings);
      const requireReady = () => {
        if (this.turns.isStopped()) throw new Error('Bot is shutting down.');
        if (!this.host.isLive(segment.appSessionId))
          throw new Error('It closed before it was ready. Try again.');
        this.requireAllowed(settings.login);
      };
      if (interrupt && previous !== undefined) {
        // Nothing is taken from the old Home for a candidate that already cannot replace it.
        requireReady();
        interrupted = await this.interruptTurn(previous);
      }
      await this.turns.ended();
      // A long turn can outlast the idle candidate's runtime.
      if (!this.host.isLive(segment.appSessionId)) {
        segment = await this.openCandidate(settings);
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
  private async openCandidate(settings: BotHomeSettings): Promise<BotHomeSegment> {
    if (this.candidate !== undefined) this.close(this.candidate);
    const segment = newHomeSegment(settings.login);
    const { appSessionId, botTools } = segment;
    this.candidate = appSessionId;
    const release = this.host.reserve(appSessionId);
    try {
      const command = this.service.peek((bot) => homeCommand(settings, bot));
      if (!(await this.host.create(command, appSessionId, { botTools }))) {
        throw new Error('DROIDEX has too many chats open to start another. Close one and retry.');
      }
    } finally {
      release();
    }
    const unopened = `It could not start on ${labelForLogin(settings.login, false)}.`;
    if (!this.host.isLive(appSessionId)) throw new Error(unopened);
    const ready = await Promise.race([
      this.applySettings(appSessionId, settings),
      pause(CANDIDATE_READY_MS).then(() => false),
    ]);
    if (!ready) throw new Error(unopened);
    return segment;
  }

  private async interruptTurn(segment: string): Promise<boolean> {
    if (!this.service.peek(({ home }) => home.busy)) return false;
    await this.host.interrupt(segment);
    return true;
  }

  /** Not awaited: a runtime slow to close holds nothing up, and it can no longer act for Bot. */
  close(segment: string): void {
    void this.persist('close a Home session', async () => {
      await this.host.stop(segment);
      this.turns.closed(segment);
    });
  }
}
