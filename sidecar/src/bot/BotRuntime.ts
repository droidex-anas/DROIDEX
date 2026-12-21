import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BOT_DEFAULT_NAME,
  type BotHomeSettings,
  type BotSnapshot,
  type BotToolRole,
  type ProviderStatus,
} from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { droidexUserDataDir } from '../droidexPaths.js';
import { sessionFilePath } from '../history.js';
import { reconcileDelivery, type DeliveryReconciliation } from '../sessionAutomationDelivery.js';
import type { AutomaticSessionLaunch, SessionCreateCommand } from '../SessionLifecycle.js';
import type { SessionManager } from '../SessionManager.js';
import { botToolSet, type BotSessionServe } from './botMcpServer.js';
import { homeGuidance, inboxDigest, settingsKey, settingsNotice, userTurn } from './botGuidance.js';
import type { BotService } from './BotService.js';
import type { BotInboxItem, BotRecord } from './botStore.js';
import { BotTimer, nextBotDeadline } from './botTimers.js';
import { homeToolHandlers } from './botTools.js';

/** Home runs on the first of these that is signed in, in this order. */
const HOME_HARNESSES = ['codex', 'claude'] as const;
const COALESCE_MS = 500;
const BUSY_RETRY_MS = 5_000;
const UNAVAILABLE_RETRY_MS = 30_000;
const QUOTA_RETRY_MS = 60_000;

/** The sessions Home runs on, as SessionManager provides them. */
export interface BotHomeHost {
  whenSessionsKnown: () => Promise<void>;
  catalog: () => Promise<readonly ProviderStatus[]>;
  homeFolder: () => Promise<string>;
  reserve: (appSessionId: string) => () => void;
  exists: (appSessionId: string) => boolean;
  isLive: (appSessionId: string) => boolean;
  create: (
    command: SessionCreateCommand,
    appSessionId: string,
    launch: AutomaticSessionLaunch,
  ) => Promise<boolean>;
  resume: (appSessionId: string) => Promise<void>;
  deliver: (
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
    deliveryId: string,
  ) => Promise<AutomationDeliveryReceipt>;
  reconcile: (appSessionId: string, deliveryId: string) => Promise<DeliveryReconciliation>;
}

export function sessionManagerHomeHost(manager: SessionManager): BotHomeHost {
  return {
    whenSessionsKnown: () => manager.whenSessionsKnown(),
    catalog: () => manager.chatProviderCatalog(),
    homeFolder: async () => {
      const folder = join(droidexUserDataDir(), 'bot', 'home');
      await mkdir(folder, { recursive: true });
      return folder;
    },
    reserve: (id) => manager.reserveBotSession(id),
    exists: (id) => manager.sessionSummary(id) !== undefined,
    isLive: (id) => manager.registry.getLive(id) !== undefined,
    create: (command, id, launch) => manager.lifecycle.createAutomatic(command, id, launch),
    resume: async (id) => {
      await manager.lifecycle.resume(id, true);
    },
    deliver: (id, prompt, isCurrent, deliveryId) =>
      manager.lifecycle.deliverScheduled(id, prompt, isCurrent, { deliveryId }),
    reconcile: (id, deliveryId) => {
      const path = sessionFilePath(manager.sessionSummary(id)?.providerSessionId ?? id);
      return path ? reconcileDelivery(path, deliveryId) : Promise.resolve('unknown');
    },
  };
}

/** Home's first settings: the first signed-in harness, on its default model and effort. */
function defaultHomeSettings(catalog: readonly ProviderStatus[]): BotHomeSettings | undefined {
  for (const provider of HOME_HARNESSES) {
    const status = catalog.find((item) => item.provider === provider);
    if (status?.readiness !== 'ready') continue;
    const model =
      status.models.find((item) => item.id === status.defaultModelId) ?? status.models.at(0);
    if (!model) continue;
    const effort = model.defaultReasoningEffort;
    return { login: { provider }, modelId: model.id, ...(effort && { reasoningEffort: effort }) };
  }
  return undefined;
}

function homeCommand(settings: BotHomeSettings, cwd: string, title: string): SessionCreateCommand {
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

/** The user's queued messages go first, together; background items wait for a turn of their own. */
function nextHomeInput(bot: BotRecord) {
  if (bot.home.queued.length > 0) {
    return {
      messageIds: bot.home.queued.map(({ messageId }) => messageId),
      itemIds: [],
      text: userTurn(bot.home.queued),
    };
  }
  if (bot.inbox.length === 0) return undefined;
  return {
    messageIds: [],
    itemIds: bot.inbox.map(({ id }) => id),
    text: inboxDigest(bot.inbox, bot.commitments),
  };
}

interface HomeTurn {
  segment: string;
  deliveryId: string;
  sourceMessageId?: string;
}

/**
 * Bot's live Home orchestration. It writes only through BotService: every
 * delivery is claimed in the store before the runtime sees it and settled from
 * its receipt, one Home turn at a time, the user's messages first.
 */
export class BotRuntime {
  private readonly timer = new BotTimer(() => {
    this.wake();
  });
  /** The Customize revision each live Home runtime was launched with. */
  private readonly launchedWith = new Map<string, string>();
  private recovery?: Promise<void>;
  private recovered = false;
  private opening?: Promise<BotSnapshot>;
  private draining?: Promise<void>;
  private pending = false;
  private turn?: HomeTurn;
  private stopped = false;

  constructor(
    private readonly service: BotService,
    private readonly host: BotHomeHost,
  ) {}

  /**
   * At boot, before anything is delivered: settles what the last run left in
   * flight, then schedules the next deadline and delivers what is queued.
   */
  async start(): Promise<void> {
    this.recovery ??= this.recover();
    await this.recovery;
    this.wake();
  }

  /** `bot.open`: gives Home a segment on its default harness and resumes the active one. */
  open(): Promise<BotSnapshot> {
    this.opening ??= this.openOnce().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  /** `bot.home.send`: stored first, then delivered ahead of any background item, even over the quota line. */
  async send(text: string): Promise<string> {
    const messageId = await this.service.queueHomeMessage(text);
    this.wake();
    return messageId;
  }

  /** A background update for Home, coalesced with the ones that arrive close to it. */
  async notify(item: Omit<BotInboxItem, 'id' | 'at'>): Promise<string> {
    const id = await this.service.queueInboxItem(item, Date.now() + COALESCE_MS);
    this.wake();
    return id;
  }

  /** Called after every store commit: the next deadline may have moved. */
  committed(): void {
    this.timer.schedule(this.service.peek(nextBotDeadline));
  }

  /** At shutdown: no timer fires and nothing more is delivered. */
  stop(): void {
    this.stopped = true;
    this.timer.stop();
  }

  /** What a Bot session opens with. Only Home's active segment opens, on create or resume. */
  serve(appSessionId: string, role: BotToolRole): BotSessionServe {
    if (role !== 'home') throw new Error('Bot child chats are not available yet.');
    const bot = this.service.readRecord();
    if (bot.home.activeAppSessionId !== appSessionId) {
      throw new Error('This Bot Home segment is no longer active, so it was not opened.');
    }
    this.launchedWith.set(appSessionId, settingsKey(bot));
    return {
      guidance: homeGuidance(bot),
      handlers: homeToolHandlers({
        service: this.service,
        requireCurrent: () => {
          if (this.stopped || this.activeSegment() !== appSessionId) {
            throw new Error('This Home segment is no longer active; nothing was changed.');
          }
        },
        turn: () => (this.turn?.segment === appSessionId ? this.turn : undefined),
      }),
    };
  }

  private activeSegment(): string | undefined {
    return this.service.peek((bot) => bot.home.activeAppSessionId);
  }

  private async openOnce(): Promise<BotSnapshot> {
    await this.start();
    const active = this.activeSegment() ?? (await this.startSegment());
    if (active && this.host.exists(active) && !this.host.isLive(active)) {
      await this.host.resume(active);
    }
    this.wake();
    return this.service.snapshot();
  }

  /**
   * Settles a delivery a previous run left in flight by its id: no row means
   * the runtime never had it, so it is sent again; anything else is not.
   */
  private async recover(): Promise<void> {
    await this.host.whenSessionsKnown();
    const { delivery } = this.service.readRecord();
    if (delivery) {
      const found = this.host.exists(delivery.segment)
        ? await this.host.reconcile(delivery.segment, delivery.deliveryId)
        : 'not-delivered';
      await this.service.settleHomeDelivery(
        delivery.deliveryId,
        found === 'not-delivered' ? 'held' : 'delivered',
      );
    }
    await this.service.endHomeTurn();
    this.recovered = true;
    this.committed();
  }

  private async startSegment(): Promise<string | undefined> {
    // With no signed-in harness Home has no segment yet; Customize says why.
    const settings = defaultHomeSettings(await this.host.catalog());
    if (!settings) return undefined;
    const appSessionId = randomUUID();
    await this.service.startHomeSegment(
      { appSessionId, login: settings.login, botTools: botToolSet('home'), startedAt: Date.now() },
      settings,
    );
    return appSessionId;
  }

  private wake(): void {
    if (this.stopped) return;
    this.pending = true;
    this.draining ??= this.drain().finally(() => {
      this.draining = undefined;
      if (this.pending) this.wake();
    });
  }

  private async drain(): Promise<void> {
    while (this.pending && !this.stopped) {
      this.pending = false;
      try {
        await this.deliverNext();
      } catch (error) {
        console.error('Bot could not deliver to Home', error);
      }
    }
  }

  private async deliverNext(): Promise<void> {
    if (!this.recovered || this.turn) return;
    const bot = this.service.readRecord();
    const { activeAppSessionId: segment, settings } = bot.home;
    if (!segment || !settings || bot.delivery) return;
    if (bot.retryAt !== undefined && bot.retryAt > Date.now()) return;
    const input = nextHomeInput(bot);
    if (!input) return;
    // Background wakes pass admission; the user's own messages always go.
    if (input.messageIds.length === 0 && !(await this.admitBackground(bot, settings.login))) {
      return;
    }
    const key = settingsKey(bot);
    const deliveryId = randomUUID();
    await this.service.claimHomeDelivery({
      deliveryId,
      segment,
      messageIds: input.messageIds,
      itemIds: input.itemIds,
    });
    const isCurrent = () =>
      !this.stopped &&
      this.service.peek(
        (current) =>
          current.delivery?.deliveryId === deliveryId &&
          current.home.activeAppSessionId === segment,
      );
    const sourceMessageId = input.messageIds.at(-1) ?? bot.lastUserMessageId;
    this.turn = { segment, deliveryId, ...(sourceMessageId && { sourceMessageId }) };
    const prompt = this.withSettingsNotice(bot, segment, input.text);
    const receipt = this.host.exists(segment)
      ? await this.host.deliver(segment, prompt, isCurrent, deliveryId)
      : await this.createSegment(bot, segment, prompt, deliveryId, isCurrent);
    if (receipt.status !== 'accepted') this.turn = undefined;
    await this.settle(segment, deliveryId, receipt, key);
  }

  private async admitBackground(bot: BotRecord, login: BotHomeSettings['login']): Promise<boolean> {
    if (bot.paused) return false;
    if ((await this.service.admit(login)) === 'admitted') return true;
    await this.service.holdHome(Date.now() + QUOTA_RETRY_MS);
    return false;
  }

  // A runtime that resumes is given the current settings; a live one launched on older ones is told.
  private withSettingsNotice(bot: BotRecord, segment: string, text: string): string {
    const launched = this.host.isLive(segment) ? this.launchedWith.get(segment) : undefined;
    return launched !== undefined && launched !== settingsKey(bot)
      ? `${settingsNotice(bot)}\n\n${text}`
      : text;
  }

  private async createSegment(
    bot: BotRecord,
    segment: string,
    prompt: string,
    deliveryId: string,
    isCurrent: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    const settings = bot.home.settings;
    if (!settings) return { status: 'unavailable', error: 'Home has no settings.' };
    const first: { receipt?: Promise<AutomationDeliveryReceipt> } = {};
    const release = this.host.reserve(segment);
    try {
      const command = homeCommand(
        settings,
        await this.host.homeFolder(),
        bot.profile.name ?? BOT_DEFAULT_NAME,
      );
      const started = await this.host.create(command, segment, {
        botTools: botToolSet('home'),
        firstTurn: {
          prompt: () => prompt,
          isCurrent,
          deliveryId,
          dispatched: (receipt) => {
            first.receipt = receipt;
          },
        },
      });
      if (!started) return { status: 'busy', retryOn: 'capacity' };
    } finally {
      release();
    }
    return (await first.receipt) ?? { status: 'unavailable', error: 'Home did not open.' };
  }

  private async settle(
    segment: string,
    deliveryId: string,
    receipt: AutomationDeliveryReceipt,
    key: string,
  ): Promise<void> {
    const hold = (ms: number) =>
      this.service.settleHomeDelivery(deliveryId, 'held', Date.now() + ms);
    switch (receipt.status) {
      case 'accepted':
        this.launchedWith.set(segment, key);
        // Hooked first, so the turn's end frees Home even if the receipt write fails.
        void receipt.settled
          .catch(() => undefined)
          .then(async () => {
            this.turn = undefined;
            await this.service.endHomeTurn();
            this.wake();
          })
          .catch((error: unknown) => {
            console.error('Bot could not end the Home turn', error);
          });
        await this.service.settleHomeDelivery(deliveryId, 'delivered');
        return;
      case 'unknown': {
        // The runtime may have the prompt, so only a delivery it surely never had is sent again.
        if ((await this.host.reconcile(segment, deliveryId)) === 'not-delivered') {
          return hold(BUSY_RETRY_MS);
        }
        await this.service.settleHomeDelivery(deliveryId, 'delivered');
        await this.service.endHomeTurn();
        return;
      }
      case 'busy':
        return hold(receipt.retryOn === 'capacity' ? UNAVAILABLE_RETRY_MS : BUSY_RETRY_MS);
      case 'cancelled':
        return hold(BUSY_RETRY_MS);
      case 'unavailable':
        console.error('Bot Home could not take a delivery:', receipt.error);
        return hold(UNAVAILABLE_RETRY_MS);
    }
  }
}
