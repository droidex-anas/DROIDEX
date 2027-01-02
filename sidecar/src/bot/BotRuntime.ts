import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  addressees,
  BOT_ASKER,
  harnessDefinition,
  ownTeammateId,
  PROVIDER_KINDS,
  BOT_HOME_HARNESSES,
  type Autonomy,
  type BotCommand,
  type BotCommitmentStatus,
  type BotDelegation,
  type BotDecisionChoice,
  type BotFileRef,
  type BotHomeSettings,
  type BotLogin,
  type BotSnapshot,
  type BotToolRole,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ProviderStatus,
  type ServerEvent,
  type SessionSummary,
  type Teammate,
  type TranscriptEvent,
} from '@droidex/protocol';
import { getAutomationManager } from '../automations/AutomationManager.js';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type { CanvasWorkspace } from '../canvas/CanvasWorkspace.js';
import { droidHome, enabledDroidProfiles } from '../droidProfiles.js';
import { errMsg } from '../errors.js';
import { sanitizeSegment } from '../gitWorktrees.js';
import type { LibraryService } from '../library/LibraryService.js';
import { leadWords } from '../projects/leadWords.js';
import { storedProviderSessionIds, sessionFilePath } from '../history.js';
import { codexBotSignedIn } from '../providers/codex/CodexProvider.js';
import { reconcileDroidDelivery } from '../providers/droid/droidDeliveries.js';
import { hasDroidLogin } from '../providers/droid/droidLogin.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { droidBotRefusal } from '../DroidRuntime.js';
import { isSignedIn } from '../providers/providerProbes.js';
import { reconcileDelivery, type DeliveryReconciliation } from '../sessionAutomationDelivery.js';
import type {
  AutomaticSessionLaunch,
  ScheduledTurnOptions,
  SessionCreateCommand,
} from '../SessionLifecycle.js';
import type { SessionManager } from '../SessionManager.js';
import { userAsk } from '../sidebar/botMessage.js';
import { transcriptEnding } from '../sidebar/transcriptEnding.js';
import type { Suggestions } from '../suggestions/Suggestions.js';
import type { TeammateAnswer } from '../teammates/TeammateAsks.js';
import { botToolSet, type BotSessionServe } from './botMcpServer.js';
import { teammateAskId } from './teammateTalk.js';
import {
  childGuidance,
  FIRST_MEETING,
  fromDroidex,
  homeGuidance,
  inboxDigest,
  settingsKey,
  settingsNotice,
  userTurn,
} from './botGuidance.js';
import {
  BotMutationError,
  type BotDelegationUpdate,
  type BotHomeSettingsCommand,
  type BotService,
  type NewInboxItem,
} from './BotService.js';
import { childRole, isLoginEnabled } from './botRoles.js';
import {
  COALESCE_MS,
  activeChild,
  botName,
  chatProvider,
  isActiveChildIntent,
  type BotHomeDelivery,
  type BotRecord,
} from './botStore.js';
import { explainAdmissionRefusal, refusalText, type BotLoginAvailability } from './botRouter.js';
import { BotTimer, nextBotDeadline } from './botTimers.js';
import { homeToolHandlers } from './botTools.js';
import { ChatNews, chatNewsHost, type ChatNewsHost } from './chatNews.js';
import { TeammateLook, teammateLookHost, type TeammateLookHost } from './teammateLook.js';
import { TeammateProposals, type ProposalAnswer } from './teammateProposal.js';
import { botFolder } from './childFolder.js';
import { BotChildLauncher, checkChildWorkspace } from './childLaunch.js';
import { childInScope, mayWork, requireChildDispatch, requireChildScope } from './childScope.js';
import { awaitedDelivery, lastDelivery } from './childDeliveries.js';
import { recoverChildMessages, tellOwner } from './childMessages.js';
import { QuietChildren } from './childQuiet.js';
import { RestingChildren } from './childRest.js';
import { AwakeWhileWorking } from './keepAwake.js';
import { followChildSettings, startedChild, updateChildSettings } from './childSettings.js';
import { latestSteps } from './childStatus.js';
import { childToolHandlers, type ChildToolContext } from './childTools.js';
import { isControlNotice } from './commitments.js';
import {
  checkDelegation,
  harnessView,
  readHarnessState,
  withKnownUsage,
  within,
  type HarnessReading,
} from './customize.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';
import { homeCheckpoint, openWork } from './homeCheckpoint.js';
import { briefOf, HomeReply, homePage, userWords } from './homeConversation.js';
import { newsForHome, newsForOwners } from './homeNews.js';
import { helperToolHandlers } from './helpers.js';
import { heldUntil } from './homeHolds.js';
import { followedPullRequests, handedOver, homeReply } from './homeSuggestions.js';
import {
  BotHomeSwitch,
  homeCommand,
  homeModelPool,
  newHomeSegment,
  type HomeLoginStatus,
} from './homeSwitch.js';
import type { OpenProjects } from './projectTools.js';
import { localTime, remindersAhead, type RemindersAhead } from './reminders.js';
import { workerOfAsk } from './workerAsks.js';
import { activityDetail, activityRows, fileRows, openFile } from './views.js';
import { UserApprovals } from './userApprovals.js';
import { userChatStarter, type StartUserChat } from './userChats.js';
import { BotWatches, type BotPrWatchService, type BotWatchOptions } from './watches.js';

/** How far back a chat's last reply is looked for, and how much of its end Home reads. */
const READ_EVENTS = 200;
const LAST_REPLY_CHARS = 4_000;
const BUSY_RETRY_MS = 5_000;
const UNAVAILABLE_RETRY_MS = 30_000;
const LONGEST_RETRY_MS = 15 * 60_000;

/** How often in a row Home may miss a delivery, as while it closes, before the user hears of it. */
const QUIET_REFUSALS = 2;
const NO_ANSWER = 'It is not answering. If this goes on, restart it from the menu at the top.';

/** Doubles each time in a row that Home could not open or its turn failed. */
function backoff(timesInARow: number): number {
  return Math.min(UNAVAILABLE_RETRY_MS * 2 ** (timesInARow - 1), LONGEST_RETRY_MS);
}

/** How soon usage without a fresh reading is read again. */
const READING_RETRY_MS = 60_000;

const NOTHING_OPEN = fromDroidex('You have no open work now.');

/** What a live Home runtime was last given of what changes outside its conversation. */
interface HomeKnows {
  /** Its Customize revision, from `settingsKey`. */
  settings: string;
  work?: string;
}

type SuggestedTaskRef = NonNullable<Extract<BotCommand, { type: 'bot.home.send' }>['task']>;

/** The teammates in Bot's chat, each with a conversation of its own. */
interface TeammatesHost {
  list: () => readonly Teammate[];
  remove: (id: string) => Promise<void>;
  /** Resolves once the message is on its way. Rejects with why it could not be sent, and then no answer follows. */
  ask: (id: string, teammate: Teammate, prompt: string) => Promise<unknown>;
  /** Told of each answer, again in the next run when `tell` failed. */
  onAnswer: (tell: (answer: TeammateAnswer) => Promise<void>) => void;
  /** The ids of those at work on a message from this chat. */
  atWork: () => Iterable<string>;
  /** Ask ids with a saved or live report-back, so boot recovery does not fail them. */
  pendingAsks: () => ReadonlySet<string>;
}

/** The sessions Home runs on, as SessionManager provides them. */
export interface BotHomeHost {
  news: ChatNewsHost;
  teammateLook: TeammateLookHost;
  teammates: TeammatesHost;
  projects: () => OpenProjects | undefined;
  /** What a Project's lead last told the user, as far as it can be read. */
  leadSaid: (appSessionId: string) => Promise<string>;
  /** Opens a chat or Design session of the user's own. */
  startUserChat: StartUserChat;
  whenSessionsKnown: () => Promise<void>;
  catalog: () => Promise<readonly ProviderStatus[]>;
  /** Why Bot chats cannot run on this ready harness, as far as is known; the user's own chats may still run. */
  homeRefusal: (provider: BotHomeSettings['login']['provider']) => Promise<string | undefined>;
  /** Home's folder under Bot's name, made if missing, with what `current` holds moved into it. */
  homeFolder: (name: string, current: string | undefined) => Promise<string>;
  /** The folders the user works in here already, which Bot may work in without asking. */
  knownFolders: () => Promise<string[]>;
  reserve: (appSessionId: string) => () => void;
  exists: (appSessionId: string) => boolean;
  /** Whether it has a conversation to go on with. One cut short while it opened exists without one. */
  isResumable: (appSessionId: string) => boolean;
  /** Resolves once a closing runtime has finished indexing its transcript, or undefined when not closing. */
  waitForPendingClose?: (appSessionId: string) => Promise<void> | undefined;
  isLive: (appSessionId: string) => boolean;
  /** Whether it runs a turn, or agents of its own that wake it when they finish. */
  isWorking: (appSessionId: string) => boolean;
  /** When it last did something, its newest steps and the end of its last reply, as far as they can be read. */
  readLatest: (appSessionId: string) => Promise<{
    lastActive?: string;
    steps?: ReturnType<typeof latestSteps>;
    lastReply?: string;
  }>;
  /** One page of its transcript, the newest or the one before a cursor. */
  readPage: (
    appSessionId: string,
    before?: string,
  ) => Promise<{ rows: TranscriptEvent[]; nextCursor?: string }>;
  create: (
    command: SessionCreateCommand,
    appSessionId: string,
    launch: AutomaticSessionLaunch,
  ) => Promise<boolean>;
  resume: (appSessionId: string) => Promise<void>;
  /** This account's models and readiness, once its sign-in was checked; undefined when DROIDEX does not know the harness. */
  loginStatus: (login: BotLogin) => Promise<HomeLoginStatus | undefined>;
  /** What Bot could run on this Alt account, asked of Droid itself, or why it cannot be read. */
  readAltLogin: (profile: DroidProfile) => Promise<BotLoginAvailability>;
  /** Moves an open chat to another model or effort; false when it closed before that applied. */
  updateSettings: (
    appSessionId: string,
    settings: { modelId: string; reasoningEffort: BotHomeSettings['reasoningEffort'] | null },
  ) => Promise<boolean>;
  /** Changes an open chat's autonomy; false when its harness did not take it. */
  setAutonomy: (appSessionId: string, autonomy: Autonomy) => Promise<boolean>;
  /** What the chat runs on, open or closed. */
  summary: (
    appSessionId: string,
  ) =>
    | Pick<SessionSummary, 'modelId' | 'reasoningEffort' | 'autonomy' | 'streaming' | 'usageLimit'>
    | undefined;
  stop: (appSessionId: string) => Promise<void>;
  /** Ends a running turn so a message can go now. */
  interrupt: (appSessionId: string) => Promise<void>;
  /** How many Stops the chat has had, the user's and Bot's, which shows whether one landed meanwhile. */
  stopCount: (appSessionId: string) => number;
  /** Keeps the computer from falling asleep on its own while it is on. */
  keepAwake?: (isOn: boolean) => void;
  /** The guess in Bot's composer and the tasks in its panel. */
  suggestions?: Pick<Suggestions, 'botChanged' | 'botTasks'>;
  deliver: (
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
    deliveryId: string,
    prepare?: ScheduledTurnOptions['prepare'],
  ) => Promise<AutomationDeliveryReceipt>;
  /**
   * Gives a prompt to the turn it is running. `taken` once the model has it;
   * after `declined` it surely does not, and the turn may take no more.
   */
  steer: (
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
  ) => Promise<'taken' | 'declined' | 'unknown'>;
  /** Settles a delivery from what the chat's own harness, `provider`, keeps of it. */
  reconcile: (
    appSessionId: string,
    deliveryId: string,
    provider: ProviderKind | undefined,
  ) => Promise<DeliveryReconciliation>;
}

/** How long the check of Droid's version may hold up Bot's status, routes and settings. */
const DROID_CHECK_WAIT_MS = 4_000;

/** How long a harness may take over a Stop. One that hangs never answers, and closing its chat ends it. */
const STOP_WAIT_MS = 10_000;

function tookStop(stop: Promise<void>): Promise<boolean> {
  return Promise.race([stop.then(() => true), delay(STOP_WAIT_MS, false, { ref: false })]);
}

export function sessionManagerHomeHost(
  manager: SessionManager,
  projects: () => OpenProjects | undefined,
  canvases: () => Promise<CanvasWorkspace>,
): BotHomeHost {
  /** Its open session, unless it is closing. */
  const openSession = (id: string) => {
    const live = manager.registry.getLive(id);
    return live && !live.session.isClosed && !live.turn.closeMode ? live : undefined;
  };
  const isWorking = (id: string) => {
    const live = openSession(id);
    return !!live && (live.turn.streaming || manager.childSessions.hasUnsettledChildren(id));
  };
  const latest = (id: string) => manager.timeline.tail(id, READ_EVENTS, true).catch(() => []);
  const leadSaid = async (id: string) => leadWords(await latest(id));
  const chatSaid = async (id: string) => transcriptEnding(await latest(id)).reply;
  return {
    news: chatNewsHost(manager, () => projects()?.projects, { isWorking, chatSaid, leadSaid }),
    teammateLook: teammateLookHost(manager),
    teammates: {
      list: () => manager.teammates.list(),
      remove: (id) => manager.teammateChats.remove(id),
      ask: (id, teammate, prompt) =>
        manager.teammateAsks.ask({ id, teammate, prompt, asker: BOT_ASKER }),
      onAnswer: (tell) => {
        manager.teammateAsks.onBotAnswer(tell);
      },
      atWork: () => manager.teammateAsks.answeringBot((id) => workerOfAsk(id) === undefined),
      pendingAsks: () => manager.teammateAsks.pendingBotAsks(),
    },
    projects,
    leadSaid: async (id) => (await leadSaid(id)).slice(-LAST_REPLY_CHARS),
    startUserChat: userChatStarter(manager, canvases),
    whenSessionsKnown: () => manager.whenSessionsKnown(),
    catalog: () => botCatalog(manager),
    homeRefusal: async (provider) => {
      if (provider === 'codex' && !(await codexBotSignedIn()))
        return 'Bot cannot run on Codex yet. Check its sign-in and version.';
      // Starting a Bot chat waits for the whole check, so a slow one rules nothing out here.
      if (provider === 'droid') return within(droidBotRefusal(), DROID_CHECK_WAIT_MS);
      return undefined;
    },
    homeFolder: async (name, current) => {
      const folder = join(botFolder(), sanitizeSegment(name) || 'bot');
      // Fails on a folder that already holds files, so none are ever replaced.
      if (current !== undefined && current !== folder && existsSync(current)) {
        const automations = getAutomationManager();
        await rename(current, folder);
        try {
          await automations.moveFolder(current, folder);
        } catch (error) {
          await rename(folder, current);
          throw error;
        }
      }
      await mkdir(folder, { recursive: true });
      return folder;
    },
    knownFolders: () => manager.sidebarFolders(),
    reserve: (id) => manager.botChats.reserve(id),
    // Its persisted row counts too, but not a launch's reservation, which is still creating it.
    exists: (id) =>
      manager.sessionSummary(id) !== undefined || manager.registry.hasPersistedSession(id),
    isResumable: (id) => manager.sessionSummary(id) !== undefined,
    waitForPendingClose: (id) => manager.lifecycle.waitForPendingClose(id),
    // A runtime that exited or is closing can stay registered until its cleanup ends.
    isLive: (id) => openSession(id) !== undefined,
    isWorking,
    readLatest: async (id) => {
      const events = await latest(id);
      const last = events.at(-1);
      const lastReply = transcriptEnding(events).reply.slice(-LAST_REPLY_CHARS);
      const steps = latestSteps(events);
      return {
        ...(last && { lastActive: new Date(last.ts).toISOString() }),
        ...(steps.length > 0 && { steps }),
        ...(lastReply && { lastReply }),
      };
    },
    readPage: async (id, before) => {
      const { events: rows, olderCursor } = await (before === undefined
        ? manager.timeline.pageToNow(id)
        : manager.timeline.page(id, { cursor: before }));
      return { rows, ...(olderCursor && { nextCursor: olderCursor }) };
    },
    create: (command, id, launch) =>
      launch.startedBy?.by === 'bot'
        ? manager.chatLaunches.createBotChild(command, id, launch)
        : manager.lifecycle.createAutomatic(command, id, launch),
    resume: async (id) => {
      await manager.lifecycle.resume(id, true);
    },
    loginStatus: (login) => loginStatus(manager, login),
    readAltLogin: (profile) => readAltLogin(manager, profile),
    updateSettings: (id, settings) => manager.setChatModel(id, settings),
    setAutonomy: (id, autonomy) => manager.setAutonomy(id, autonomy),
    summary: (id) => manager.sessionSummary(id),
    stop: async (id) => {
      try {
        await tookStop(manager.lifecycle.interrupt(id));
      } finally {
        await manager.lifecycle.close(id);
      }
    },
    interrupt: async (id) => {
      const live = manager.registry.getLive(id);
      const isSame = () => manager.registry.getLive(id) === live;
      if (!(await tookStop(manager.lifecycle.interrupt(id))) && isSame())
        await manager.lifecycle.close(id);
    },
    stopCount: (id) => manager.lifecycle.stopCount(id),
    // The desktop app holds it for as long as this process runs.
    keepAwake: (isOn) => {
      process.send?.({ type: 'bot.keepAwake', isOn });
    },
    suggestions: manager.suggestions,
    deliver: (id, prompt, isCurrent, deliveryId, prepare) =>
      manager.lifecycle.deliverScheduled(id, prompt, isCurrent, { deliveryId, prepare }),
    steer: (id, prompt, isCurrent) =>
      new Promise((resolve, reject) => {
        let outcome: 'declined' | 'unknown' = 'declined';
        manager.lifecycle
          .steerRunningTurn(id, prompt, isCurrent, false, {
            accepted: () => {
              outcome = 'unknown';
            },
            declined: () => {
              outcome = 'declined';
            },
            acknowledged: () => {
              resolve('taken');
            },
          })
          .then(() => {
            resolve(outcome);
          }, reject);
      }),
    // Droid's own transcript does not show whether a prompt arrived, so DROIDEX keeps a record of its own.
    reconcile: (id, deliveryId, provider) =>
      provider === 'droid'
        ? reconcileDroidDelivery(id, deliveryId)
        : reconcileSegment(manager, id, deliveryId),
  };
}

/**
 * Checks every harness Bot uses, all at once, so one the user has just
 * signed in to counts. One that failed to answer last time is asked again
 * without waiting, so a harness that hangs does not hold up Bot on every read.
 */
async function botCatalog(manager: SessionManager): Promise<ProviderStatus[]> {
  const known = await harnessStatuses(manager);
  await Promise.all(
    PROVIDER_KINDS.filter((provider) => harnessDefinition(provider).bot).map((provider) => {
      const checked = manager.whenHarnessChecked(provider);
      const last = known.find((status) => status.provider === provider);
      return last?.readiness === 'error' ? Promise.resolve() : checked;
    }),
  );
  return harnessStatuses(manager);
}

/** What Bot may start on its own: a chat can open on a harness that names no account, but Bot needs one signed in. */
async function harnessStatuses(manager: SessionManager): Promise<ProviderStatus[]> {
  const catalog = await manager.chatProviderCatalog();
  const usable = catalog.filter(({ provider }) => harnessDefinition(provider).bot);
  return usable.map((status) => ({
    ...status,
    ...(status.readiness === 'ready' && !isSignedIn(status) && { readiness: 'unauthenticated' }),
    ...(status.provider === 'droid' && { models: botDroidModels(status.models) }),
  }));
}

/** A Bot chat opens on its own Factory home, which holds none of the login's custom models. */
function botDroidModels(models: readonly ModelInfo[]): ModelInfo[] {
  return models.filter(({ isCustom }) => !isCustom);
}

async function loginStatus(
  manager: SessionManager,
  { provider, droidProfile }: BotLogin,
): Promise<HomeLoginStatus | undefined> {
  await manager.whenHarnessChecked(provider);
  const status = (await harnessStatuses(manager)).find((item) => item.provider === provider);
  if (!status || !droidProfile) return status;
  if (!enabledDroidProfiles().includes(droidProfile)) return undefined;
  let { readiness } = status;
  // Main's sign-in says nothing about this account's.
  if (readiness === 'ready' || readiness === 'unauthenticated')
    readiness = hasDroidLogin(droidHome(droidProfile)) ? 'ready' : 'unauthenticated';
  // Empty until a chat is open on this account. Main's models say nothing about what it offers.
  return { readiness, models: manager.altModels(droidProfile) };
}

async function readAltLogin(
  manager: SessionManager,
  droidProfile: DroidProfile,
): Promise<BotLoginAvailability> {
  if (!enabledDroidProfiles().includes(droidProfile))
    return { readiness: 'unauthenticated', models: [] };
  try {
    const { models, ...defaults } = await manager.readAltCatalog(droidProfile);
    return { readiness: 'ready', ...defaults, models: botDroidModels(models) };
  } catch (error) {
    return { readiness: 'error', models: [], message: errMsg(error) };
  }
}

/** Bot's side of SessionInteractions and computer use: what its chats ask, answered on the user's or Bot's word. */
export function sessionManagerInteractions(manager: SessionManager): BotInteractionPort {
  const interactions = manager.projectInteractions;
  return {
    pendingApprovals: (id) => interactions.pendingApprovals(id),
    respondToApproval: (id, requestId, outcome) =>
      interactions.respondToApproval(id, requestId, outcome, true),
    userChat: (id) => {
      const chat = manager.registry.getLive(id)?.summary;
      if (!chat || chat.projectTools || manager.isBotSession(id) || manager.isChatHidden(id))
        return undefined;
      return { cwd: chat.cwd, isPlanning: chat.interactionMode === 'spec' };
    },
    note: (id, text) => {
      // What it tells of is done, so a line that cannot be kept holds nothing up.
      manager.appendStoredStatus(id, text, { newSetting: true }).catch((error: unknown) => {
        console.error('Bot could not leave a line in a chat', error);
      });
    },
    isQuestionPending: (id, requestId) => interactions.isQuestionPending(id, requestId),
    answerQuestion: (id, requestId, answers, deliveryId, isCurrent) =>
      manager.timeline.recordAnswer(
        id,
        answers[0]?.answer ?? '',
        deliveryId,
        () => isCurrent() && manager.answerQuestion(id, requestId, answers),
      ),
    appQuestion: (requestId) => manager.computerUse.tool?.question(requestId),
    followUser: (text, show) => {
      manager.computerUse.follow(text, show);
    },
  };
}

/**
 * Reads every transcript the segment's persisted row names, since a Bot
 * transcript can outlive its display summary. Only a segment with no session,
 * row or transcript at all surely never had the delivery; otherwise every
 * provider transcript in its chain must be read before "not delivered" holds.
 */
async function reconcileSegment(
  manager: SessionManager,
  appSessionId: string,
  deliveryId: string,
): Promise<DeliveryReconciliation> {
  const current = manager.sessionSummary(appSessionId)?.providerSessionId ?? appSessionId;
  const providerIds = storedProviderSessionIds(appSessionId, current);
  const chain = [...new Set([appSessionId, ...providerIds])].map((id) => ({
    id,
    path: sessionFilePath(id),
  }));
  const paths = chain.flatMap(({ path }) => (path ? [path] : []));
  if (paths.length === 0) {
    return manager.isBotSession(appSessionId) ? 'unknown' : 'not-delivered';
  }
  // The app id may name no transcript, unless the row also records it as a provider id; a missing provider transcript may have held the delivery.
  if (chain.some(({ id, path }) => !path && providerIds.includes(id))) return 'unknown';
  const found = await Promise.all(paths.map((path) => reconcileDelivery(path, deliveryId)));
  if (found.includes('delivered')) return 'delivered';
  return found.includes('unknown') ? 'unknown' : 'not-delivered';
}

/** Home's first settings: the first harness Bot is signed in to and may use, on its default model and effort. */
async function defaultHomeSettings(
  host: BotHomeHost,
  catalog: readonly ProviderStatus[],
  delegation: Pick<BotDelegation, 'logins'>,
): Promise<BotHomeSettings | undefined> {
  for (const provider of BOT_HOME_HARNESSES) {
    const status = catalog.find((item) => item.provider === provider);
    if (status?.readiness !== 'ready' || !isLoginEnabled({ provider }, delegation)) continue;
    const model =
      status.models.find((item) => item.id === status.defaultModelId) ?? status.models.at(0);
    if (!model || (await host.homeRefusal(provider))) continue;
    const effort = model.defaultReasoningEffort;
    return { login: { provider }, modelId: model.id, ...(effort && { reasoningEffort: effort }) };
  }
  return undefined;
}

/**
 * The user's queued messages go first, together, past any background hold, and
 * with them whatever the user did with a control, so Home never answers
 * without knowing it, nor what was said in its chat between them and a teammate. Other items wait for a turn of their own, after their window,
 * unless a full account or a failed turn holds those up: then Home hears them here.
 */
function nextHomeInput(bot: BotRecord, now: number) {
  const readingId = bot.proposalReading?.id;
  if (bot.home.queued.length > 0) {
    const heldUp = bot.holds.updates?.reason !== undefined && heldUntil(bot, 'updates') > now;
    const news = heldUp ? newsForHome(bot).filter(({ id }) => id !== readingId) : [];
    const items =
      news.length > 0
        ? news
        : bot.inbox.filter(
            (item) => item.to === undefined && (item.quiet === true || isControlNotice(item)),
          );
    const words = userTurn(
      bot.home.queued.map(({ messageId, text }) => {
        const brief = briefOf(bot, messageId);
        return { text: brief === undefined ? text : `${fromDroidex(brief)}\n\n${text}` };
      }),
    );
    return {
      messageIds: bot.home.queued.map(({ messageId }) => messageId),
      itemIds: items.map(({ id }) => id),
      text: items.length > 0 ? `${inboxDigest(items, bot.commitments)}\n\n${words}` : words,
    };
  }
  const reading = readingId
    ? bot.inbox.find((item) => item.id === readingId && item.to === undefined)
    : undefined;
  const news =
    heldUntil(bot, 'updates') > now || (bot.paused && reading !== undefined)
      ? []
      : newsForHome(bot);
  const items = reading && !news.some(({ id }) => id === reading.id) ? [reading, ...news] : news;
  if (items.length === 0) return undefined;
  return {
    messageIds: [],
    itemIds: items.map(({ id }) => id),
    text: inboxDigest(items, bot.commitments),
  };
}

interface HomeTurn {
  segment: string;
  deliveryId: string;
  /** The user's messages this turn answers; none for a background turn. */
  messageIds: readonly string[];
  sourceMessageId?: string;
  /** It turned a message down, so what the user sends now waits for the next turn. */
  declinedSteer?: true;
  /** The user's last edit of Bot's memory that this turn knows. */
  memoryRevision: number;
  /** The Set-it-up proposal reading id this turn is answering, if any. */
  readingId?: string;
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
  private readonly told = new Map<string, HomeKnows>();
  private recovery?: Promise<void>;
  private recovered = false;
  private opening?: Promise<BotSnapshot>;
  private draining?: Promise<void>;
  private pending = false;
  private turn?: HomeTurn;
  /** Times in a row that Home could not open. */
  private refusals = 0;
  /** Home turns in a row that failed before they were done. */
  private failures = 0;
  /** Resolves once the last accepted Home turn has ended in the store. */
  private turnEnded = Promise.resolve();
  /** Resolves once the last message given to a running turn is settled in the store. */
  private steered = Promise.resolve();
  private stopped = false;
  /** Ends the wait for a hand-over that may never come back. */
  private abandonHandOver?: () => void;
  /** Ends the wait for a turn that may never end. */
  private abandonTurn?: () => void;
  private readonly children: BotChildLauncher;
  private readonly decisions?: BotDecisions;
  private readonly userApprovals?: UserApprovals;
  private readonly watches: BotWatches;
  private readonly resting: RestingChildren;
  private readonly homeSwitch: BotHomeSwitch;
  /** The user's own chats and Projects, as far as Bot hears of them. */
  readonly news: ChatNews;
  private readonly teammateLook: TeammateLook;
  private readonly proposals: TeammateProposals;
  private harnesses?: HarnessReading;
  private readonly reply = new HomeReply();
  /** The chats whose page the user has taken. */
  private readonly takenPages = new Set<string>();
  private readonly awake: AwakeWhileWorking;
  private readonly quiet: QuietChildren;
  /** This sidecar run, which holds the native callbacks of the decisions it opens. */
  private readonly runId = Date.now();

  constructor(
    private readonly service: BotService,
    private readonly host: BotHomeHost,
    private readonly library?: LibraryService,
    private readonly interactions?: BotInteractionPort,
    prWatch?: BotPrWatchService,
    watchOptions?: BotWatchOptions,
  ) {
    this.resting = new RestingChildren(service, (chat) => host.isWorking(chat));
    this.quiet = new QuietChildren(service, (chat) => host.isWorking(chat));
    this.awake = new AwakeWhileWorking((isOn) => host.keepAwake?.(isOn));
    this.watches = new BotWatches(
      service,
      host,
      prWatch,
      () => {
        this.wake();
      },
      watchOptions,
    );
    this.news = new ChatNews(service, host.news);
    this.teammateLook = new TeammateLook(service, host.teammateLook);
    this.proposals = new TeammateProposals(service, {
      teammateLook: host.teammateLook,
      removeTeammate: (id) => host.teammates.remove(id),
      turnReadingId: (segment) =>
        this.turn?.segment === segment ? this.turn.readingId : undefined,
      interruptIfPureReading: (readingId) => {
        if (this.turn?.readingId === readingId && this.turn.messageIds.length === 0) {
          void this.host.interrupt(this.turn.segment).catch(() => undefined);
        }
      },
      wake: () => {
        this.wake();
      },
      isStopped: () => this.stopped,
    });
    this.children = new BotChildLauncher(
      service,
      host,
      () => {
        if (this.stopped) throw new Error('Bot is shutting down.');
      },
      this.watches,
    );
    service.projections.projectFiles = (bot) => fileRows(bot, library);
    service.projections.projectHarnesses = (delegation) =>
      this.harnesses && harnessView(this.harnesses, delegation);
    if (interactions) {
      this.decisions = new BotDecisions(
        service,
        interactions,
        this.runId,
        (subject, isCurrent) => this.watches.mergePr(subject, isCurrent),
        watchOptions?.run,
      );
      this.userApprovals = new UserApprovals(service, interactions, watchOptions?.run);
    }
    this.homeSwitch = new BotHomeSwitch(service, host, {
      handedOver: async () => {
        await this.draining;
      },
      ended: () => this.turnEnded,
      isStopped: () => this.stopped,
      resume: () => {
        this.wake();
      },
      closed: (segment) => {
        this.told.delete(segment);
      },
    });
  }

  /**
   * At boot, reconciles the previous Home delivery before dispatching its
   * queue. Child recovery can run while Home accepts and delivers messages.
   */
  async start(): Promise<void> {
    this.recovery ??= this.recover().catch((error: unknown) => {
      // Every step reads the store, so the next start can run them again.
      this.recovery = undefined;
      throw error;
    });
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

  /**
   * `bot.home.send`: stored first, once per request, then delivered ahead of any
   * background item, even over the quota line. The user typed it, so what it says
   * about using an app from now on counts, once. One that begins with a
   * teammate's name goes to that teammate instead, also while Bot is paused.
   */
  async send(text: string, requestId?: string, task?: SuggestedTaskRef): Promise<string> {
    const targets = task ? [] : addressees(text, this.host.teammates.list());
    if (targets.length > 0) return this.sendToTeammates(targets, text, requestId);
    const tasks = this.host.suggestions?.botTasks;
    const found = task && tasks?.find(task.workspace, task.key);
    const handed = task && { ...task, brief: found && handedOver(task.workspace, found) };
    const { messageId, isNew } = await this.service.queueHomeMessage(text, requestId, handed);
    if (isNew) {
      this.interactions?.followUser(text, (change) => this.service.recordNewSetting(change));
      if (task) tasks?.hide(task.workspace, task.key);
    }
    this.wake();
    if (isNew) await this.decisions?.freeHome();
    return messageId;
  }

  private async sendToTeammates(
    teammates: readonly Teammate[],
    text: string,
    messageId: string = randomUUID(),
  ): Promise<string> {
    if (await this.service.recordToTeammates(text, messageId, teammates))
      for (const teammate of teammates)
        this.askTeammate(teammate, text, teammateAskId(messageId, teammate.id), messageId).catch(
          (error: unknown) => {
            console.error(
              `Bot could not record what became of a message to ${teammate.name}`,
              error,
            );
          },
        );
    return messageId;
  }

  /** Opening its conversation can take a while, so nobody waits for this. */
  private async askTeammate(
    teammate: Teammate,
    text: string,
    ask: string,
    messageId: string,
  ): Promise<void> {
    const { service, host } = this;
    const { name, chat } = service.peek((bot) => ({
      name: botName(bot),
      chat: bot.home.activeAppSessionId,
    }));
    try {
      if (chat === undefined) throw new Error(`${name} has not started yet.`);
      await host.teammates.ask(ask, teammate, userAsk({ name, chat }, text));
    } catch (error) {
      // The next start says that it may not have arrived.
      if (this.stopped) return;
      const failure = { id: ask, teammate, text: errMsg(error), failed: true } as const;
      await service.recordTeammateAnswer(failure, host.teammates.atWork);
      return;
    }
    await service.recordTeammates(host.teammates.atWork, messageId);
  }

  /** Follows whom Bot itself asked, and who a stop or a failure ended. */
  private noteTeammates(): void {
    const { atWork } = this.host.teammates;
    const shown = this.service.peek(({ home }) => home.teammates ?? []);
    if (!this.recovered || isDeepStrictEqual([...atWork()], shown)) return;
    this.service.recordTeammates(atWork).catch((error: unknown) => {
      console.error('Bot could not record which teammates are at work', error);
    });
  }

  /** `bot.home.withdraw`: takes back a message no turn was given, and suggests the task it handed over again. */
  async withdraw(messageId: string): Promise<number> {
    const { seq, task } = await this.service.withdrawHomeMessage(messageId);
    if (task) this.host.suggestions?.botTasks.restore(task.workspace, task.key);
    return seq;
  }

  /** `bot.proposal.answer`: drives setUp, stop, notNow, and undo on a teammate proposal card. */
  answerProposal(messageId: string, answer: ProposalAnswer): Promise<number> {
    return this.proposals.answer(messageId, answer);
  }

  /** `bot.home.read`: the conversation across segments, one page at a time from the newest. */
  homeMessages(before?: string) {
    const page = this.service.peek((bot) => homePage(bot, before));
    if (!page) throw new BotMutationError('not-found', 'That message is no longer kept.');
    return structuredClone(page);
  }

  /**
   * `bot.home.stop`: ends the Home turn running now, or with none running the
   * one about to take the messages already sent. Any later turn is left alone,
   * also when the request is repeated.
   */
  async stopHome(requestId: string = randomUUID()): Promise<number> {
    const running = this.turn;
    const waiting = this.service.peek(({ home }) =>
      home.busy ? [] : home.queued.map(({ messageId }) => messageId),
    );
    // A turn still being handed over has nothing to interrupt yet, and may be over once it has.
    await this.draining;
    const { turn } = this;
    const isTarget =
      turn && (turn === running || turn.messageIds.some((id) => waiting.includes(id)));
    const target = await this.service.recordHomeStop(
      requestId,
      isTarget ? turn.deliveryId : undefined,
    );
    // It may have ended while that was saved.
    if (this.turn && this.turn.deliveryId === target) await this.host.interrupt(this.turn.segment);
    return this.service.peek(({ seq }) => seq);
  }

  /**
   * `bot.restart`: Home goes on in a fresh session, also when the old one no
   * longer answers. Everything Bot saved stays, and its children keep working.
   */
  async restart(requestId: string = randomUUID()): Promise<number> {
    await this.start();
    const { delivery } = this.service.readRecord();
    const arrived = delivery && (await this.whatArrived(delivery));
    const replaced = await this.service.restartHome(
      requestId,
      newHomeSegment,
      () => this.homeSwitch.canRestart(),
      arrived,
    );
    if (replaced !== undefined) {
      this.proposals.abortReading();
      if (this.turn?.segment === replaced) this.turn = undefined;
      this.abandonTurn?.();
      this.steered = Promise.resolve();
      // What it had half said goes with it.
      this.reply.finish();
      this.opening = undefined;
      this.refusals = 0;
      this.failures = 0;
      this.abandonHandOver?.();
      this.homeSwitch.close(replaced);
    }
    this.wake();
    return this.service.peek(({ seq }) => seq);
  }

  /** A background update for Home, coalesced with the ones that arrive close to it. */
  async notify(item: NewInboxItem): Promise<string> {
    const id = await this.service.queueInboxItem(item, Date.now() + COALESCE_MS);
    this.wake();
    return id;
  }

  /** `bot.home.updateSettings`: replies once recorded; fields still pending settle in later batches. */
  async updateHomeSettings(command: BotHomeSettingsCommand) {
    await this.start();
    return this.homeSwitch.update(command);
  }

  /** `bot.decision.settle`: the user's choice, recorded before the request it answers is settled. */
  async settleDecision(
    decisionId: string,
    revision: number,
    choice: BotDecisionChoice,
    eventId: string,
  ) {
    if (!this.decisions) throw new Error('Bot decisions are unavailable.');
    await this.start();
    return this.decisions.settle(decisionId, revision, choice, eventId);
  }

  /** `bot.snapshot`: the record, with the harnesses and quota as their owners report them now. */
  async snapshot(catalog = this.host.catalog()): Promise<BotSnapshot> {
    const reading = await readHarnessState(this.host, this.service, await catalog);
    this.harnesses = withKnownUsage(reading, this.harnesses);
    return this.service.snapshot();
  }

  /** `bot.activity.list`: every row, at one `seq`. */
  activity(statuses?: readonly BotCommitmentStatus[]) {
    return this.service.peek((bot) => ({ seq: bot.seq, rows: activityRows(bot, statuses) }));
  }

  /** `bot.activity.read` */
  commitment(commitmentId: string) {
    return this.service.peek((bot) => {
      const item = bot.commitments.find((entry) => entry.commitmentId === commitmentId);
      if (!item) throw new BotMutationError('not-found', 'That Bot commitment does not exist.');
      return { seq: bot.seq, detail: activityDetail(bot, item, this.host.isWorking) };
    });
  }

  /** `bot.files.list`: every output Bot recorded, at one `seq`. */
  files() {
    return this.service.peek((bot) => ({ seq: bot.seq, rows: fileRows(bot, this.library) }));
  }

  /** `bot.files.open`: only a recorded output opens, and only while its owner still allows it. */
  openFile(ref: BotFileRef) {
    const opened = this.service.peek((bot) => openFile(bot, ref, this.library));
    if (!opened) throw new BotMutationError('not-found', 'Bot recorded no such file.');
    return opened;
  }

  /** `bot.profile.update`: a new name also moves Home's folder, once Home is between turns. */
  async updateProfile(...update: Parameters<BotService['updateProfile']>): Promise<number> {
    const seq = await this.service.updateProfile(...update);
    this.wake();
    return seq;
  }

  /** `bot.delegation.update`: the next launch, route and admission read it, and children it no longer covers stop working. */
  async updateDelegation(expectedRevision: number, input: BotDelegationUpdate): Promise<number> {
    const current = this.service.peek((bot) => bot.delegation);
    const delegation = await checkDelegation(input, current, this.host);
    const seq = await this.service.updateDelegation(expectedRevision, delegation);
    await this.interruptHeld();
    this.wake();
    return seq;
  }

  /** `bot.pause` and `bot.resume` */
  async setPaused(paused: boolean, requestId?: string): Promise<number> {
    const seq = await this.service.setPaused(paused, requestId);
    await this.interruptHeld();
    this.wake();
    return seq;
  }

  /** `bot.commitment.pause` */
  async pauseCommitment(commitmentId: string, revision: number): Promise<number> {
    const seq = await this.service.pauseCommitment(commitmentId, revision);
    await this.interruptHeld();
    this.wake();
    return seq;
  }

  /** `bot.commitment.resume` */
  async resumeCommitment(commitmentId: string, revision: number): Promise<number> {
    const seq = await this.service.resumeCommitment(commitmentId, revision);
    this.wake();
    return seq;
  }

  /** `bot.commitment.cancel` and Home's `item_cancel`: its children lose their bindings in the same commit, then close. */
  async cancelCommitment(
    commitmentId: string,
    revision: number,
    requireHome?: () => void,
  ): Promise<number> {
    const { value: chats, seq } = await this.service.cancelCommitment(
      commitmentId,
      revision,
      requireHome,
    );
    await this.closeStopped(chats);
    return seq;
  }

  /** `bot.commitment.steer` */
  async steerCommitment(
    commitmentId: string,
    revision: number,
    text: string,
    requestId?: string,
  ): Promise<number> {
    const seq = await this.service.steerCommitment(commitmentId, revision, text, requestId);
    this.wake();
    await this.decisions?.freeHome();
    return seq;
  }

  /** `bot.chat.read`: any chat Bot ever had, whether or not it is still open. */
  async readChat(chat: string, before?: string) {
    const isOwn = this.service.peek((bot) => chatProvider(bot, chat) !== undefined);
    if (!isOwn) throw new BotMutationError('not-found', 'That is not a chat of Bot.');
    return this.host.readPage(chat, before);
  }

  /** `bot.chat.updateSettings`: what Home may change on a child, asked by the user. */
  async updateChatSettings({
    requestId,
    chat,
    epoch,
    expectedRevision,
    changes: { modelId: model, reasoningEffort: effort, autonomy },
  }: Extract<BotCommand, { type: 'bot.chat.updateSettings' }>) {
    await this.start();
    const requireCurrent = () => {
      if (this.stopped) throw new Error('Bot is shutting down.');
      const child = this.service.peek((bot) => startedChild(bot, chat));
      if (!child)
        throw new BotMutationError('not-found', 'That chat has stopped or not started yet.');
      if (child.epoch !== epoch)
        throw new BotMutationError('stale', 'That chat changed.', { epoch: child.epoch });
    };
    requireCurrent();
    const { service, host, children, decisions } = this;
    const { settingsRevision, fields } = await updateChildSettings(
      { service, host, children, decisions, requireCurrent, byUser: true },
      { chat, expectedRevision, model, effort, autonomy },
    );
    return {
      requestId,
      chat,
      settingsRevision,
      fields: {
        ...(fields.model && { modelId: fields.model }),
        ...(fields.effort && { reasoningEffort: fields.effort }),
        ...(fields.autonomy && { autonomy: fields.autonomy }),
      },
    };
  }

  /** `bot.chat.stop` */
  async stopChat(chat: string, epoch: number): Promise<number> {
    const { value: chats, seq } = await this.service.stopChildByUser(chat, epoch);
    await this.closeStopped(chats);
    return seq;
  }

  /** Whether a step of Home or a writer child runs without the user, by its autonomy (Section 4.3), or one of a chat they handed to Bot. */
  allowStep(chat: string, approval: ProviderApprovalRequest): boolean {
    return (
      this.decisions?.allowStep(chat, approval) === true ||
      this.userApprovals?.allowStep(chat, approval) === true
    );
  }

  /** Before a writer child's step waits on the user, a grant the user issued may let it run once. */
  consumeGrant(chat: string, approval: ProviderApprovalRequest): Promise<boolean> | undefined {
    return this.decisions?.consumeGrant(chat, approval);
  }

  /** Session events: Home's words join the conversation, a native request of Home or a child becomes a decision, a child's question reaches Home, and so does what the user's own chats come to. */
  observe(event: ServerEvent): void {
    this.observeHome(event);
    const decisions = this.decisions;
    if (this.stopped) return;
    this.news.observe(event);
    this.teammateLook.observe(event);
    this.observePage(event);
    if (event.type === 'event.appended') this.quiet.heard(event.event.appSessionId);
    if (event.type === 'session.child') this.quiet.heard(event.child.parentAppSessionId);
    if (event.type === 'session.closed') this.resting.atRest(event.appSessionId);
    if (event.type === 'session.updated' && !event.session.streaming)
      this.resting.atRest(event.session.appSessionId);
    if (['session.closed', 'session.updated', 'session.child'].includes(event.type))
      this.noteWorking();
    if (event.type === 'session.updated' && ownTeammateId(event.session)) this.noteTeammates();
    if (event.type === 'teammates.items') {
      void this.proposals.markAdded(event.teammates).catch((error: unknown) => {
        console.error('Bot could not mark added teammate offers', error);
      });
    }
    if (!decisions) return;
    const failed = (error: unknown) => {
      console.error('Bot could not route a child request', error);
    };
    switch (event.type) {
      case 'approval.requested': {
        const { appSessionId, requestId } = event.request;
        decisions.approvalRequested(appSessionId, requestId).catch(failed);
        this.userApprovals?.allowWaiting(appSessionId, requestId).catch(failed);
        return;
      }
      case 'question.requested':
        decisions
          .questionAsked(event.question)
          .then((asked) => {
            if (asked) this.wake();
          })
          .catch(failed);
        return;
      case 'interaction.cancelled':
      case 'question.answered':
        decisions.requestClosed(event.appSessionId, event.requestId).catch(failed);
        return;
      case 'session.updated':
        followChildSettings(this.service, this.host, event.session.appSessionId).catch(failed);
        if (!event.session.streaming) this.watches.childIdle(event.session.appSessionId);
        return;
      default:
        return;
    }
  }

  /** A Bot chat's turn ended by itself, so a child that still owes a report has stopped without one. */
  chatTurnEnded(chat: string, reply: string, error?: string): void {
    if (chat === this.activeSegment()) {
      this.homeTurnEnded(chat, error);
      return;
    }
    if (this.stopped) return;
    const child = this.service.peek((bot) => activeChild(bot, chat));
    if (child) void this.watches.findPr(child);
    const delivery = lastDelivery(this.service, chat);
    if (!delivery || this.host.isWorking(chat)) return;
    this.service
      .childStopped(chat, delivery.actionId, { reply, ...(error && { error }) })
      .catch((failure: unknown) => {
        console.error(`Bot could not record that child ${chat} stopped`, failure);
      });
  }

  /** Once the user gave back or closed a page they had taken, what waited for it can go on. */
  private observePage(event: ServerEvent): void {
    if (event.type !== 'browser.updated' && event.type !== 'browser.closed') return;
    const { appSessionId: chat = '', userControl = false } =
      event.type === 'browser.updated' ? event.state : { appSessionId: event.appSessionId };
    if (userControl) this.takenPages.add(chat);
    else if (this.takenPages.delete(chat)) this.pageReturned(chat);
  }

  private pageReturned(chat: string): void {
    const child = this.service.peek((bot) => activeChild(bot, chat));
    if (!child && chat !== this.activeSegment()) return;
    const text = child
      ? `The user no longer has the browser of child ${chat} (${child.title}). If it waited for that, message it to go on.`
      : 'The user no longer has your browser. Go on with what waited for it. If nothing did, there is nothing to say.';
    this.notify({
      source: 'home',
      key: `browser:${chat}`,
      text,
      ...(child && { commitmentId: child.commitmentId }),
    }).catch((error: unknown) => {
      console.error('Bot could not record that a browser is back', error);
    });
  }

  /** A Home turn that failed took its input with it, so Home goes on from there by itself. */
  private homeTurnEnded(segment: string, error?: string): void {
    if (this.stopped) return;
    const failed = (failure: unknown) => {
      console.error('Bot could not record how a Home turn ended', failure);
    };
    if (error === undefined) {
      this.failures = 0;
      // Home works again, so what waited is checked against its account anew.
      if (this.service.peek(({ holds }) => holds.updates))
        this.service.endHomeHold('updates').catch(failed);
      return;
    }
    this.failures += 1;
    const limit = this.host.summary(segment)?.usageLimit;
    const retryAt = Math.max(Date.now() + backoff(this.failures), limit?.resetsAt ?? 0);
    this.service
      .recordHomeFailure({ segment, text: error, ...(limit && { limit }) }, retryAt)
      .catch(failed);
  }

  private observeHome(event: ServerEvent): void {
    if (event.type === 'event.appended') {
      const row = event.event;
      if (row.role === 'primary' && row.appSessionId === this.activeSegment())
        this.saveReply(row.appSessionId, this.reply.add(row));
    } else if (event.type === 'session.updated' && !event.session.streaming) {
      const { appSessionId } = event.session;
      if (appSessionId === this.activeSegment()) this.saveReply(appSessionId, this.reply.finish());
    } else if (event.type === 'session.closed' && event.appSessionId === this.activeSegment()) {
      // A session that closes mid-turn never reports itself idle.
      this.saveReply(event.appSessionId, this.reply.finish());
    }
  }

  private saveReply(segment: string, text: string | undefined): void {
    if (text === undefined) return;
    this.service.recordHomeReply(segment, text).catch((error: unknown) => {
      console.error('Bot could not save a Home reply', error);
    });
  }

  /** Called after every store commit: the next deadline may have moved. */
  committed(): void {
    this.timer.schedule(this.service.peek(nextBotDeadline));
    // Recovery settles what the last run left first.
    if (this.recovered && !this.stopped) {
      this.watches.sync();
      this.userApprovals?.committed();
      this.host.suggestions?.botChanged(this.service.peek(homeReply));
      this.host.suggestions?.botTasks.follows(this.service.peek(followedPullRequests));
    }
    this.decisions?.releaseStale().catch((error: unknown) => {
      console.error('Bot could not release a withdrawn request', error);
    });
  }

  private noteWorking(): void {
    const { isWorking } = this.host;
    this.awake.note(
      this.service.peek(
        ({ home, intents }) =>
          (home.activeAppSessionId !== undefined && isWorking(home.activeAppSessionId)) ||
          intents.some(
            (intent) =>
              intent.child && isActiveChildIntent(intent) && isWorking(intent.child.appSessionId),
          ),
      ),
    );
  }

  /** At shutdown: no timer fires and nothing more is delivered. */
  stop(): void {
    this.stopped = true;
    this.timer.stop();
    this.watches.stop();
    this.resting.stop();
    this.awake.stop();
    this.quiet.stop();
    this.news.stop();
    this.teammateLook.stop();
    this.proposals.abortReading();
    this.decisions?.stop();
  }

  /** At shutdown, once Home's session closed: its last delivery has its receipt in the store. */
  async settled(): Promise<void> {
    await this.draining;
    await this.turnEnded;
    await this.steered;
  }

  /** Whether Bot still has something to do by itself, which a sidecar without windows stays for. */
  wakesDue(): number {
    return this.service.peek(nextBotDeadline) === undefined ? 0 : 1;
  }

  /** What the user would miss with DROIDEX closed. */
  remindersAhead(): RemindersAhead | undefined {
    return this.service.peek(remindersAhead);
  }

  /** What a Bot session opens with. Only Home's active segment or its candidate replacement opens. */
  serve(appSessionId: string, role: BotToolRole): BotSessionServe {
    if (role !== 'home') return this.serveChild(appSessionId, role);
    const bot = this.service.readRecord();
    if (
      bot.home.activeAppSessionId !== appSessionId &&
      !this.homeSwitch.isCandidate(appSessionId)
    ) {
      throw new Error('This Bot Home segment is no longer active, so it was not opened.');
    }
    this.told.set(appSessionId, { settings: settingsKey(bot) });
    return {
      home: {
        name: () => this.service.peek(botName),
        said: (words) => this.service.peek((bot) => userWords(bot, words)),
        sent: (chat) => this.news.follow(chat, 'You messaged it.'),
        isUserTurn: () =>
          !this.stopped &&
          this.activeSegment() === appSessionId &&
          this.turn?.segment === appSessionId &&
          this.turn.messageIds.length > 0,
        propose: (input, prepare, save) =>
          this.proposals.propose(
            appSessionId,
            input,
            prepare,
            () => {
              if (this.stopped || this.activeSegment() !== appSessionId) {
                throw new Error('This Home segment is no longer active; nothing was changed.');
              }
            },
            save,
          ),
      },
      guidance: homeGuidance(bot),
      handlers: homeToolHandlers({
        service: this.service,
        children: this.children,
        host: this.host,
        decisions: this.decisions,
        userApprovals: this.userApprovals,
        watches: this.watches,
        news: this.news,
        library: this.library,
        cancelItem: (...item) => this.cancelCommitment(...item),
        requireCurrent: () => {
          if (this.stopped || this.activeSegment() !== appSessionId) {
            throw new Error('This Home segment is no longer active; nothing was changed.');
          }
        },
        turn: () => (this.turn?.segment === appSessionId ? this.turn : undefined),
      }),
    };
  }

  private serveChild(appSessionId: string, role: Exclude<BotToolRole, 'home'>): BotSessionServe {
    const binding = () =>
      this.service.peek(({ intents }) =>
        intents.find(({ child }) => child?.appSessionId === appSessionId),
      );
    const child = binding()?.child;
    if (!child || childRole(child.kind) !== role)
      throw new Error('This chat has no owned Bot child binding for its tool role.');
    const requireCurrent = () => {
      const current = binding();
      if (
        this.stopped ||
        current?.child?.epoch !== child.epoch ||
        current.state === 'cancelled' ||
        current.state === 'failed' ||
        current.state === 'refused'
      ) {
        throw new Error('This Bot child binding is no longer active.');
      }
      this.service.peek((bot) => {
        requireChildScope(bot, child);
      });
    };
    requireCurrent();
    const checkWorkspace = async () => {
      await checkChildWorkspace(child);
      requireCurrent();
    };
    const requireDispatch = () => {
      this.service.peek((bot) => {
        requireChildDispatch(bot, child);
      });
    };
    const context: ChildToolContext = {
      service: this.service,
      library: this.library,
      watches: this.watches,
      child,
      requireCurrent,
      checkWorkspace,
      requireDispatch,
      wake: () => {
        this.wake();
      },
    };
    const { children, decisions, host } = this;
    return {
      guidance: childGuidance(role, child),
      validateWorkspace: async (cwd) => {
        if (cwd !== child.workspace.cwd)
          throw new Error('This Bot child can open only in the folder reserved for it.');
        await checkWorkspace();
        requireDispatch();
      },
      handlers: {
        ...childToolHandlers(context),
        ...(role === 'writer' && helperToolHandlers({ ...context, children, decisions, host })),
      },
    };
  }

  private activeSegment(): string | undefined {
    return this.service.peek((bot) => bot.home.activeAppSessionId);
  }

  private async openOnce(): Promise<BotSnapshot> {
    await this.start();
    // One reading serves Home and the reply, so no harness is waited for twice.
    const catalog = this.host.catalog();
    await Promise.all([catalog, this.openHome(catalog)]);
    this.wake();
    return this.snapshot(catalog);
  }

  private async openHome(catalog: ReturnType<BotHomeHost['catalog']>): Promise<void> {
    const ready = await this.isLoginReady(this.service.peek(({ home }) => home.settings));
    await this.homeSwitch.prepareSegment();
    const active = this.activeSegment() ?? (await this.startSegment(await catalog));
    if (ready && active && this.host.exists(active) && !this.host.isLive(active)) {
      // It can wait on the harness for a minute and reports its own failure, so Bot shows meanwhile.
      this.host.resume(active).catch((error: unknown) => {
        console.error('Bot could not resume Home', error);
      });
    }
    if (!ready) return;
    // The user is here and Home can open, so nothing waits out an earlier failure.
    this.refusals = 0;
    await this.service.endHomeHold('all');
  }

  /** A harness can open without an account, so Home's sign-in is checked before its runtime starts. */
  private async isLoginReady(settings: BotHomeSettings | undefined): Promise<boolean> {
    if (!settings) return false;
    return (await this.host.loginStatus(settings.login))?.readiness === 'ready';
  }

  /** Closes chats whose binding a committed stop already ended. One that will not close can no longer act. */
  private async closeStopped(chats: readonly string[]): Promise<void> {
    await Promise.all(
      chats.map((chat) =>
        this.host.stop(chat).catch((error: unknown) => {
          console.error(`Bot could not close stopped child ${chat}`, error);
        }),
      ),
    );
  }

  /**
   * Ends the turn of each child that a pause or the new delegation holds. Its
   * binding stays, so it can go on once it may, and Home hears what was cut short.
   */
  private async interruptHeld(): Promise<void> {
    const held = this.service.peek((bot) =>
      bot.intents.flatMap((intent) => {
        const { child } = intent;
        if (!child || !isActiveChildIntent(intent)) return [];
        return childInScope(bot, child) && mayWork(bot, child) ? [] : [child.appSessionId];
      }),
    );
    await Promise.all(
      held
        .filter((chat) => this.host.isLive(chat))
        .map(async (chat) => {
          const cutShort = this.host.isWorking(chat) ? lastDelivery(this.service, chat) : undefined;
          try {
            await this.host.interrupt(chat);
            if (cutShort) await this.service.childStopped(chat, cutShort.actionId, 'held');
          } catch (error) {
            console.error(`Bot could not interrupt child ${chat}`, error);
          }
        }),
    );
  }

  /**
   * Settles what a previous run left in flight before anything dispatches. A
   * Home delivery is settled by its transcript: one the runtime surely never
   * had is sent again; one it may have had never is. Then decisions, messages
   * to children and the children themselves. Each step reads the store, so a
   * second boot finds nothing left to do.
   */
  private async recover(): Promise<void> {
    await this.host.whenSessionsKnown();
    const { delivery } = this.service.readRecord();
    if (delivery) {
      const { deliveryId, outcome } = await this.whatArrived(delivery);
      await this.service.settleHomeDelivery(deliveryId, outcome);
    }
    await this.service.recoverHomeTurn();
    await this.homeSwitch.recover();
    await this.service.recoverDecisions(this.runId);
    await this.service.retireChildren();
    await recoverChildMessages(this.service, this.host);
    await this.recoverChildren();
    await this.service.recoverTeammateTalk(this.host.teammates.pendingAsks());
    await this.proposals.recover();
    await this.proposals.markAdded(this.host.teammates.list());
    this.recovered = true;
    this.committed();
    if (this.stopped) return;
    const { onAnswer, atWork } = this.host.teammates;
    onAnswer(async (answer) => {
      await this.service.recordTeammateAnswer(answer, atWork);
      this.wake();
    });
    await this.news.resume();
    void this.children
      .recover(async (child, error) => {
        if (this.stopped) return;
        await this.notify({
          source: 'child',
          about: child.appSessionId,
          commitmentId: child.commitmentId,
          key: `launch:${child.appSessionId}`,
          text: `Child ${child.appSessionId} could not resume its launch. ${errMsg(error)}`,
        });
      })
      .catch((error: unknown) => {
        console.error('Bot could not recover child launches', error);
      });
  }

  /**
   * A stopped child that is still open is closed, and so is one from before
   * its tools changed, which can never go on. A running child that had not
   * reported since its last brief, message or fix may have had its turn cut
   * short, which Home hears once per such delivery.
   */
  private async recoverChildren(): Promise<void> {
    const { intents } = this.service.readRecord();
    for (const intent of intents) {
      const child = intent.child;
      if (!child || this.stopped) continue;
      const chat = child.appSessionId;
      try {
        if (!isActiveChildIntent(intent)) {
          if (this.host.isLive(chat)) await this.host.stop(chat);
          continue;
        }
        await followChildSettings(this.service, this.host, chat);
        // One whose brief may not have arrived has its own notice.
        if (intent.state !== 'delivered' || !this.host.exists(chat)) continue;
        const awaited = awaitedDelivery(intents, chat);
        if (awaited) await this.service.childStopped(chat, awaited.actionId, 'restart');
      } catch (error) {
        console.error(`Bot could not recover child ${chat}`, error);
      }
    }
  }

  private async startSegment(catalog: readonly ProviderStatus[]): Promise<string | undefined> {
    // With no signed-in harness Home has no segment yet; Customize says why.
    const { delegation } = this.service.readRecord();
    const settings = await defaultHomeSettings(this.host, catalog, delegation);
    if (!settings) return undefined;
    const segment = newHomeSegment(settings.login);
    await this.service.startHomeSegment(segment, settings);
    return segment.appSessionId;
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

  /** Hands each agent what is new of its helpers, whatever Home does meanwhile. */
  private async tellOwners(): Promise<void> {
    const { service, host } = this;
    await Promise.all(
      Array.from(service.peek(newsForOwners), ([chat, news]) =>
        tellOwner({ service, host }, chat, news),
      ),
    );
  }

  private async deliverNext(): Promise<void> {
    if (!this.recovered) return;
    await this.service.fireDue(Date.now(), this.host.isWorking);
    await this.tellOwners();
    if (this.turn) {
      await this.steerTurn(this.turn);
      return;
    }
    if (!(await this.homeSwitch.prepareSegment())) return;
    await this.homeSwitch.placeHome();
    const bot = this.service.readRecord();
    const { activeAppSessionId: segment, settings } = bot.home;
    if (!segment || !settings || bot.delivery) return;
    const now = Date.now();
    if (heldUntil(bot, 'all') > now) return;
    const input = nextHomeInput(bot, now);
    if (!input) return;
    // Background wakes pass admission; the user's own messages and Set-it-up readings always go.
    const readingId =
      bot.proposalReading?.id !== undefined && input.itemIds.includes(bot.proposalReading.id)
        ? bot.proposalReading.id
        : undefined;
    const background = input.messageIds.length === 0 && readingId === undefined;
    if (background && !(await this.admitBackground(bot, segment, settings))) return;
    const deliveryId = randomUUID();
    const claimed = await this.service.claimHomeDelivery({
      deliveryId,
      segment,
      messageIds: input.messageIds,
      itemIds: input.itemIds,
    });
    if (!claimed) {
      // A user message or a newer item arrived while this one was chosen: choose again.
      this.pending = true;
      return;
    }
    // The user may have changed anything while the account was read.
    const claim = this.service.readRecord();
    const isCurrent = () =>
      !this.stopped &&
      this.service.peek(
        (current) =>
          !(background && current.paused) &&
          current.delivery?.deliveryId === deliveryId &&
          current.home.activeAppSessionId === segment &&
          // A checkpoint names only what the user's grants allow.
          current.policyRevision === claim.policyRevision &&
          // What the user took back meanwhile goes to Home no more.
          input.itemIds.every((id) => current.inbox.some((item) => item.id === id)),
      );
    const sourceMessageId = input.messageIds.at(-1) ?? claim.lastUserMessageId;
    const { messageIds } = input;
    this.turn = {
      segment,
      deliveryId,
      messageIds,
      memoryRevision: claim.memory.userRevision,
      ...(sourceMessageId && { sourceMessageId }),
      ...(readingId && { readingId }),
    };
    const work = openWork(claim, this.host.isWorking);
    const prompt = this.withContext(claim, segment, work, input.text);
    const abandoned = new Promise<AutomationDeliveryReceipt>((resolve) => {
      this.abandonHandOver = () => {
        resolve({ status: 'cancelled' });
      };
    });
    const receipt = await Promise.race([
      this.handOver(claim, segment, prompt, deliveryId, isCurrent),
      abandoned,
    ]);
    // The user restarted Home meanwhile, which settled this delivery.
    if (this.service.peek(({ delivery }) => delivery?.deliveryId) !== deliveryId) return;
    if (receipt.status !== 'accepted') this.turn = undefined;
    await this.settle(
      segment,
      deliveryId,
      receipt,
      { settings: settingsKey(claim), work },
      readingId,
    );
  }

  /** What the user sends while Home works goes into that turn, which takes it between two steps. */
  private async steerTurn(turn: HomeTurn): Promise<void> {
    const bot = this.service.readRecord();
    if (turn.declinedSteer || bot.delivery || bot.home.queued.length === 0) return;
    const input = nextHomeInput(bot, Date.now());
    if (!input) return;
    const { messageIds, itemIds } = input;
    const { segment } = turn;
    const deliveryId = randomUUID();
    const claim = { deliveryId, segment, messageIds, itemIds, steered: true as const };
    // Not claimed as the turn ends or Home is about to move: the next turn takes it.
    if (!(await this.service.claimHomeDelivery(claim))) return;
    // Not awaited: the turn may work for long before it takes this, and Stop waits for the drain.
    this.steered = this.steer(turn, claim, input.text)
      .catch((error: unknown) => {
        console.error('Bot could not settle a message for its running turn', error);
      })
      .finally(() => {
        this.wake();
      });
  }

  private async steer(
    turn: HomeTurn,
    { deliveryId, segment, messageIds, itemIds }: BotHomeDelivery,
    text: string,
  ): Promise<void> {
    const isCurrent = () =>
      !this.stopped &&
      this.turn === turn &&
      // What the user took back meanwhile goes to Home no more.
      this.service.peek(({ inbox }) => itemIds.every((id) => inbox.some((item) => item.id === id)));
    const outcome = await this.host.steer(segment, text, isCurrent).catch((error: unknown) => {
      console.error('Bot could not hand its running turn a message', error);
      return 'unknown' as const;
    });
    if (outcome === 'declined') {
      turn.declinedSteer = true;
      await this.service.settleHomeDelivery(deliveryId, 'held');
      return;
    }
    if (outcome === 'taken') {
      turn.messageIds = [...turn.messageIds, ...messageIds];
      turn.sourceMessageId = messageIds.at(-1);
      // What it said before came first, and answers nothing of this.
      if (this.turn === turn) this.saveReply(segment, this.reply.finish());
    }
    await this.service.settleHomeDelivery(
      deliveryId,
      outcome === 'taken' ? 'delivered' : 'unknown',
    );
  }

  /** A hand-over that throws may have reached the runtime, so its transcript decides. */
  private async handOver(
    bot: BotRecord,
    segment: string,
    prompt: string,
    deliveryId: string,
    isCurrent: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    try {
      if (!this.host.isLive(segment) && !(await this.isLoginReady(bot.home.settings)))
        return { status: 'unavailable', error: 'Its account is not signed in.' };
      return this.host.exists(segment)
        ? await this.host.deliver(segment, prompt, isCurrent, deliveryId)
        : await this.createSegment(bot, segment, prompt, deliveryId, isCurrent);
    } catch (error) {
      console.error('Bot could not hand Home its turn', error);
      return { status: 'unknown', error: errMsg(error) };
    }
  }

  private async admitBackground(
    bot: BotRecord,
    segment: string,
    settings: BotHomeSettings,
  ): Promise<boolean> {
    if (bot.paused) return false;
    let pool = await homeModelPool(this.host, settings);
    if (
      !pool &&
      this.host.exists(segment) &&
      !this.host.isLive(segment) &&
      (await this.isLoginReady(settings))
    ) {
      // Opening Home lists its account's models, and spends nothing.
      await this.host.resume(segment).catch((error: unknown) => {
        console.error('Bot could not open Home to read its models', error);
      });
      pool = await homeModelPool(this.host, settings);
    }
    // A model whose pool is unknown is held, never charged to another pool's line.
    const outcome = pool ? await this.service.admit(settings.login, { pool }) : 'stale';
    if (outcome === 'admitted') return true;
    const refusal = await explainAdmissionRefusal(this.service, { ...settings, pool }, outcome);
    // The user may have moved their usage line meanwhile, so this refusal no longer counts.
    if (this.service.peek(({ policyRevision }) => policyRevision) !== bot.policyRevision) {
      this.pending = true;
      return false;
    }
    const wait = outcome === 'stale' ? READING_RETRY_MS : LONGEST_RETRY_MS;
    const until = Math.min(refusal.resetsAt ?? Infinity, Date.now() + wait);
    await this.service.holdInbox(until, refusalText(refusal));
    return false;
  }

  /**
   * Leads a turn with what its runtime does not know: the time, since Home's
   * conversation spans days, changed settings, and open work that moved. One
   * that resumes is given the current settings; a live one launched on older
   * ones is told. A segment that replaced another first hears the checkpoint,
   * and the first of all that it has met nobody yet.
   */
  private withContext(
    bot: BotRecord,
    segment: string,
    work: string | undefined,
    text: string,
  ): string {
    const told = this.host.isLive(segment) ? this.told.get(segment) : undefined;
    const isFirst =
      bot.commitments.length === 0 &&
      bot.memory.items.length === 0 &&
      !bot.conversation.some(({ kind }) => kind === 'bot');
    return [
      fromDroidex(`It is ${localTime(Date.now())}.`),
      isFirst ? FIRST_MEETING : undefined,
      told && told.settings !== settingsKey(bot) ? settingsNotice(bot) : undefined,
      bot.handoffTo === segment ? homeCheckpoint(bot) : undefined,
      work === told?.work ? undefined : (work ?? NOTHING_OPEN),
      text,
    ]
      .filter((part) => part !== undefined)
      .join('\n\n');
  }

  private async createSegment(
    bot: BotRecord,
    segment: string,
    prompt: string,
    deliveryId: string,
    isCurrent: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    const settings = bot.home.settings;
    if (!settings) return { status: 'unavailable', error: 'It has nothing to think with yet.' };
    const first: { receipt?: Promise<AutomationDeliveryReceipt> } = {};
    const release = this.host.reserve(segment);
    try {
      const started = await this.host.create(homeCommand(settings, bot), segment, {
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
    } catch (error) {
      // Before its first turn was handed over, a failed launch surely delivered nothing.
      if (!first.receipt) return { status: 'unavailable', error: errMsg(error) };
    } finally {
      release();
    }
    return (await first.receipt) ?? { status: 'unavailable', error: 'It did not open.' };
  }

  /** What became of a delivery nobody waits for any more. No transcript names a steered one. */
  private async whatArrived({ segment, deliveryId, steered }: BotHomeDelivery) {
    const found = steered ? 'unknown' : await this.reconcileHome(segment, deliveryId);
    return { deliveryId, outcome: found === 'not-delivered' ? 'held' : found } as const;
  }

  private reconcileHome(segment: string, deliveryId: string) {
    const provider = this.service.peek((bot) => chatProvider(bot, segment));
    return this.host.reconcile(segment, deliveryId, provider);
  }

  private async settle(
    segment: string,
    deliveryId: string,
    receipt: AutomationDeliveryReceipt,
    told: HomeKnows,
    readingId?: string,
  ): Promise<void> {
    const hold = (ms: number, reason?: string) =>
      this.service.settleHomeDelivery(deliveryId, 'held', { until: Date.now() + ms, reason });
    switch (receipt.status) {
      case 'accepted':
        this.refusals = 0;
        this.told.set(segment, told);
        // Hooked first, so the turn's end frees Home even if the receipt write fails.
        this.turnEnded = Promise.race([
          receipt.settled,
          new Promise<void>((resolve) => {
            this.abandonTurn = resolve;
          }),
        ])
          .catch(() => undefined)
          .then(async () => {
            // One that quitting cuts short stays open in the store, for the next start to go on with.
            if (this.stopped || this.turn?.deliveryId !== deliveryId) return;
            const endedReadingId = this.turn.readingId;
            // Before the turn is over, so its typing gives way to its words and not to nothing.
            this.saveReply(segment, this.reply.finish());
            this.turn = undefined;
            await this.service.endHomeTurn(endedReadingId);
            this.wake();
          })
          .catch((error: unknown) => {
            console.error('Bot could not end the Home turn', error);
          });
        await this.service.settleHomeDelivery(deliveryId, 'delivered');
        return;
      case 'unknown': {
        // The runtime may have the prompt, so only a delivery it surely never had is sent again.
        const found = await this.reconcileHome(segment, deliveryId);
        if (found === 'not-delivered') {
          this.refusals += 1;
          const times = this.refusals - QUIET_REFUSALS;
          await (times > 0 ? hold(backoff(times), NO_ANSWER) : hold(BUSY_RETRY_MS));
          if (times > 0 && readingId) await this.proposals.failReading(readingId);
          return;
        }
        await this.service.settleHomeDelivery(deliveryId, found);
        if (found !== 'delivered') {
          if (readingId) await this.proposals.failReading(readingId);
          return;
        }
        this.refusals = 0;
        if (!this.stopped) await this.service.endHomeTurn(readingId);
        return;
      }
      case 'busy':
        return receipt.retryOn === 'capacity'
          ? hold(UNAVAILABLE_RETRY_MS, 'DROIDEX has as many chats open as it can run by itself.')
          : hold(BUSY_RETRY_MS);
      case 'cancelled':
        return hold(BUSY_RETRY_MS);
      case 'unavailable':
        console.error('Bot Home could not take a delivery:', receipt.error);
        this.refusals += 1;
        await hold(backoff(this.refusals), receipt.error);
        if (readingId) await this.proposals.failReading(readingId);
        return;
    }
  }
}
