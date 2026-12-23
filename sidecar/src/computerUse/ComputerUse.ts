import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type {
  AgentCursorLook,
  ComputerUseApp,
  ComputerUseAppsEvent,
  ComputerUseLevel,
  ComputerUsePictureEvent,
  ComputerUseProposal,
  PermissionOutcome,
  PermissionRequest,
} from '@droidex/protocol';
import { droidexUserDataDir } from '../droidexPaths.js';
import type { ToolHandlerResult } from '../mcpToolUtils.js';
import { nextInteractionRequestId, type ProviderInteractions } from '../providers/interactions.js';
import {
  AgentDesktop,
  AgentDesktopError,
  type AgentDesktopFiles,
  type AppWindow,
  type RunningApp,
} from './agentDesktop.js';
import { AppLevels, isPartOfMacOs, isUserOnlyApp, levelAllows } from './appLevels.js';
import { permissionsIn } from './appPermissions.js';
import { COMPUTER_USE_CONFIRMATION, COMPUTER_USE_TOOL } from './computerUsePolicy.js';
import { readSnapshot, type Snapshot } from './snapshotText.js';

const execFileAsync = promisify(execFile);
// Below the shortest tool-call limit a harness enforces (Codex, about 60 s).
const APPROVAL_WAIT_MS = 45_000;
/** How long an answer that came between two calls waits for the second one. */
const ANSWER_KEPT_MS = 60_000;
/** The same for a yes in a Bot chat, whose agent may have to be told of it first. */
const BOT_YES_KEPT_MS = 30 * 60_000;
const actedSchema = z.object({
  post_state: z.unknown(),
  surfaces: z.unknown(),
  effect: z.unknown(),
});
const APP_FOLDERS = [
  '/Applications',
  '/System/Applications',
  '/System/Applications/Utilities',
  join(homedir(), 'Applications'),
];

interface ActionRule {
  /** The least an app must allow for this action to run without asking. */
  level: ComputerUseLevel;
  /** The approval card's words, and in full whatever the action enters. */
  says: (place: string, request: AppRequest) => string;
}

const ACTIONS = {
  read: { level: 'read', says: (place) => `Read ${place}` },
  screenshot: { level: 'read', says: (place) => `Take a screenshot of ${place}` },
  launch: { level: 'click', says: (place) => `Open ${place}` },
  click: { level: 'click', says: (place) => `Click ${place}` },
  // An editable combo box takes any text here, as set_value does.
  select: {
    level: 'full',
    says: (place, { text = '' }) => `Choose an option in ${place}\n${text}`,
  },
  scroll: { level: 'click', says: (place) => `Scroll ${place}` },
  right_click: { level: 'full', says: (place) => `Right-click ${place}` },
  set_value: { level: 'full', says: (place, { text = '' }) => `Type in ${place}\n${text}` },
  type: { level: 'full', says: (place, { text = '' }) => `Type in ${place}\n${text}` },
  press: { level: 'full', says: (place, { key = '' }) => `Press ${key} in ${place}` },
} satisfies Record<string, ActionRule>;

type AppAction = keyof typeof ACTIONS;
/** These act on the app, so a ref given with them means nothing. */
const WHOLE_APP_ACTIONS = new Set<AppAction>(['launch', 'screenshot', 'press']);
export const APP_ACTIONS = Object.keys(ACTIONS) as [AppAction, ...AppAction[]];

export interface AppRequest {
  action: AppAction;
  app: string;
  ref?: string | undefined;
  surface?: string | undefined;
  window?: string | undefined;
  text?: string | undefined;
  key?: string | undefined;
  direction?: string | undefined;
  amount?: number | undefined;
}

interface Target {
  name: string;
  bundleId: string;
}

/** What a level lets agents do, as the card that asks for it says. */
const GRANTS: Record<ComputerUseLevel, string> = {
  ask: 'ask first in',
  read: 'read',
  click: 'read and click in',
  full: 'read, click and type in',
};

interface Question extends Pick<PermissionRequest, 'detail' | 'access'> {
  app: Target;
  /** What the app has to allow for the question to be settled for good. */
  level: ComputerUseLevel;
  input: unknown;
}

/** A question in a chat. */
interface Card {
  chat: string;
  requestId: string;
  bundleId: string;
  level: ComputerUseLevel;
  answer: Promise<PermissionOutcome>;
  /** How many calls of the agent wait for the answer now. */
  waiting: number;
  /** Closes it, once it is answered in Settings. */
  closed: AbortController;
}

/** One call, tied to the element it named when it was made, whatever is read later. */
interface Step {
  app: Target;
  request: AppRequest;
  ref?: string | undefined;
  /** What the ref names: the element's name in quotation marks, or only its role. */
  label?: string | undefined;
  /** What it does, worded when the call came in: a later read can reuse the ref. */
  says: string;
}

/** What computer use needs from the chats it works for. */
export interface ComputerUseHost {
  interactionsFor: (chat: string) => ProviderInteractions;
  /** Who works in a chat, as its cursor says it. */
  agentName: (chat: string) => string;
  /** Whether it is one of Bot's, whose user can answer long after the agent stopped waiting. */
  isBotChat: (chat: string) => boolean;
  /** A level or a proposal changed, so Settings is out of date. */
  changed: () => void;
  /** A question, or the answer kept for it, no longer holds its chat's runtime. */
  released: () => void;
}

/**
 * What every harness's computer_use tool runs through: it names the app a call
 * is for, holds it to the level the user gave that app, and asks the user for
 * anything above it.
 */
export class ComputerUse {
  private readonly desktop: AgentDesktop;
  /** The latest snapshot of each app a chat has read, by chat and bundle ID. */
  private readonly snapshots = new Map<string, Map<string, Snapshot>>();
  /** The app each chat's agent last worked in, and the element it last used there. */
  private readonly lastSteps = new Map<string, Pick<Step, 'app' | 'ref'>>();
  /** What chats asked the user, until the agent has used the answer. */
  private readonly cards = new Map<string, Card>();
  /** The levels among those that wait in Settings too, by the same key. */
  private readonly requests = new Map<string, ComputerUseProposal>();

  constructor(
    files: AgentDesktopFiles,
    private readonly host: ComputerUseHost,
    private readonly levels = new AppLevels(),
    stateFolder = join(droidexUserDataDir(), 'computer-use'),
  ) {
    this.desktop = new AgentDesktop(files, stateFolder, (chat) => ({
      name: host.agentName(chat),
      look: levels.cursor,
    }));
  }

  async apps(): Promise<ComputerUseAppsEvent> {
    const apps = this.levels.list();
    const known = new Set(apps.map((app) => app.bundleId.toLowerCase()));
    const running = (await this.openApps()).filter(
      ({ bundleId }) => !known.has(bundleId.toLowerCase()),
    );
    return {
      type: 'computerUse.apps',
      apps,
      others: this.levels.others,
      cursor: this.levels.cursor,
      // An app has one row, for what was asked last.
      proposed: [...new Map([...this.requests.values()].map((it) => [it.bundleId, it])).values()],
      running,
    };
  }

  async setLevel(app: ComputerUseApp): Promise<void> {
    if (isUserOnlyApp(app.bundleId)) throw new Error(`Agents can never use ${app.name}.`);
    await this.levels.set(app);
    this.settleAllowed();
  }

  /** Sets the level of every app that has none of its own. */
  async setOthers(level: ComputerUseLevel): Promise<void> {
    await this.levels.setOthers(level);
    this.settleAllowed();
  }

  /** Gives every agent's cursor another look, from its next step on. */
  async setCursor(cursor: AgentCursorLook): Promise<void> {
    await this.levels.setCursor(cursor);
    this.host.changed();
  }

  dismiss(bundleId: string): void {
    for (const [key, proposal] of this.requests)
      if (proposal.bundleId === bundleId) this.settle(key);
    this.host.changed();
  }

  /** Settles every question that the levels answer now. */
  private settleAllowed(): void {
    for (const [key, { bundleId, level }] of [...this.requests, ...this.cards]) {
      if (!this.allows(bundleId, level)) continue;
      this.settle(key);
      // The level answers from here on, so taking it back leaves no Allow behind.
      this.cards.delete(key);
    }
    this.host.changed();
    this.host.released();
  }

  /** Takes a question out of Settings, and closes its card in the chat. */
  private settle(key: string): void {
    this.requests.delete(key);
    this.cards.get(key)?.closed.abort();
  }

  private allows(bundleId: string, level: ComputerUseLevel): boolean {
    return levelAllows(this.levels.of(bundleId), level);
  }

  /** Asks the user for a level in an app, kept for every chat. It waits in Settings too. */
  async requestAccess(
    chat: string,
    { app: asked, level, reason }: { app: string; level: ComputerUseLevel; reason: string },
  ): Promise<string> {
    const app = await this.resolve(asked, { installed: true });
    if (this.allows(app.bundleId, level)) return `${app.name} already allows this.`;
    const key = JSON.stringify([chat, app.bundleId, level]);
    let card = this.cards.get(key);
    if (!card) {
      this.requests.set(key, { ...app, level, reason, agent: this.host.agentName(chat) });
      this.host.changed();
      card = this.openCard(chat, key, {
        app,
        level,
        access: { reason },
        detail: [`Let agents ${GRANTS[level]} ${app.name} in every chat`, reason]
          .filter(Boolean)
          .join('\n'),
        input: { action: 'request_access', app: app.name, level },
      });
    }
    const outcome = await answerInTime(card);
    if (this.allows(app.bundleId, level)) return `${app.name} now allows this, in every chat.`;
    return outcome === 'refuse'
      ? `The user did not allow this. They are asked for each step ${app.name} does not allow.`
      : `${app.name} does not allow this yet. Go on: the user is asked for each step until they allow it.`;
  }

  /**
   * Follows what the user said in a message about using an app from now on, and
   * returns what changed, for the chat. Pass it only what the user typed.
   */
  async heardUser(message: string): Promise<string[]> {
    const permissions = permissionsIn(message);
    if (!permissions.length) return [];
    const running = await this.desktop.listApps();
    const changes: string[] = [];
    for (const { names, level } of permissions) {
      const apps = await Promise.all(names.map((name) => findApp(name, running)));
      if (!apps.every((app) => app !== undefined)) continue;
      for (const app of apps) {
        if (isOffLimits(app.bundleId, running)) {
          changes.push(`Agents can never use ${app.name}.`);
        } else if (level === 'full' && isPartOfMacOs(app.bundleId)) {
          changes.push(
            `${app.name} is part of macOS, so agents still ask. You can change that in Settings > Computer use.`,
          );
        } else {
          await this.setLevel({ name: app.name, bundleId: app.bundleId, level });
          changes.push(
            level === 'full'
              ? `Agents can now always use ${app.name}.`
              : `Agents now ask before they use ${app.name}.`,
          );
        }
      }
    }
    return changes;
  }

  async listForAgent(): Promise<string> {
    const apps = await this.openApps();
    return apps
      .map(({ name, bundleId }) => `${name} (${bundleId}): ${this.levels.of(bundleId)}`)
      .join('\n');
  }

  async run(chat: string, request: AppRequest): Promise<ToolHandlerResult> {
    const app = await this.resolve(request.app, { installed: request.action === 'launch' });
    const ref =
      request.ref && !WHOLE_APP_ACTIONS.has(request.action)
        ? this.qualifiedRef(chat, app, request.ref)
        : undefined;
    const label = ref && this.snapshots.get(chat)?.get(app.bundleId)?.labels.get(ref.split(':')[1]);
    const says = ACTIONS[request.action].says(
      label ? `${label} in ${app.name}` : app.name,
      request,
    );
    const step = { app, request, ref, label, says };
    const refusal = await this.refusal(chat, step);
    if (refusal) return refusal;
    try {
      return await this.perform(chat, step);
    } catch (error) {
      if (isRefusal(error))
        throw new Error(
          `macOS refused: ${error.message}. Ask the user to allow it in DROIDEX Settings > Computer use. Screen Recording also needs DROIDEX restarted.`,
          { cause: error },
        );
      throw error;
    }
  }

  /** How a chat's agent's cursor looks, over the user's apps and on a web page. */
  cursorLook(chat: string): AgentCursorLook {
    return this.desktop.cursorLook(chat);
  }

  /** The app a chat's agent is in, as it looks now, for the user to watch. */
  async picture(
    chat: string,
    asked: string,
  ): Promise<Pick<ComputerUsePictureEvent, 'picture' | 'isRefused'>> {
    const step = this.lastSteps.get(chat);
    if (!step || !isNamed(step.app, asked)) return { picture: null };
    const { app, ref } = step;
    try {
      const { window } = await this.windowFor(chat, app);
      const [{ data, width, height }, cursor] = await Promise.all([
        this.desktop.screenshot(window.id, 'png'),
        // The element may have gone with the step that used it.
        ref ? this.desktop.pointInWindow(chat, ref, window).catch(() => null) : null,
      ]);
      return { picture: { image: `data:image/png;base64,${data}`, width, height, cursor } };
    } catch (error) {
      // An app whose window has closed has no picture either.
      return { picture: null, isRefused: isRefusal(error) };
    }
  }

  /** How a question stands: whether a call waits for its answer now, and whether Settings has allowed or refused it. */
  question(
    requestId: string,
  ): { isAwaited: boolean; inSettings?: 'proceed_always' | 'refuse' } | undefined {
    const card = [...this.cards.values()].find((it) => it.requestId === requestId);
    if (!card) return undefined;
    const isAwaited = card.waiting > 0;
    if (!card.closed.signal.aborted) return { isAwaited };
    const isAllowed = this.allows(card.bundleId, card.level);
    return { isAwaited, inSettings: isAllowed ? 'proceed_always' : 'refuse' };
  }

  /** Whether a Bot chat has an open question or an answer still to use, which would end with its runtime. */
  isBotAsking(chat: string): boolean {
    return [...this.cards.values()].some((card) => card.chat === chat) && this.host.isBotChat(chat);
  }

  async closeChat(chat: string): Promise<void> {
    // Nobody can answer what it asked, so it asks anew once it is open again.
    for (const [key, card] of this.cards) {
      if (card.chat !== chat) continue;
      this.cards.delete(key);
      card.closed.abort();
    }
    this.snapshots.delete(chat);
    this.lastSteps.delete(chat);
    await this.desktop.end(chat);
  }

  close(): Promise<void> {
    return this.desktop.close();
  }

  private async openApps(): Promise<Target[]> {
    const running = await this.desktop.listApps();
    return running
      .filter((app) => app.isForeground && !isOffLimits(app.bundleId, running))
      .map(({ name, bundleId }) => ({ name, bundleId }));
  }

  /** The one app a call may touch. Everything after this uses its bundle ID. */
  private async resolve(asked: string, { installed }: { installed: boolean }): Promise<Target> {
    const running = await this.desktop.listApps();
    const app = await (installed
      ? findApp(asked, running)
      : running.find((target) => isNamed(target, asked)));
    if (!app)
      throw new Error(
        installed
          ? `No app named ${asked} is on this Mac. Use its name in Applications, or apps to list open apps, whose names can differ from their bundle IDs.`
          : `${asked} is not open. Use launch with its name to open it, or apps to list open apps.`,
      );
    if (isOffLimits(app.bundleId, running))
      throw new Error(`Agents can never use ${app.name}. Ask the user to do this step.`);
    return { name: app.name, bundleId: app.bundleId };
  }

  /** What to tell the agent instead of acting, or undefined when it may act. */
  private async refusal(chat: string, step: Step): Promise<string | undefined> {
    const { app, request } = step;
    const { level } = ACTIONS[request.action];
    if (this.allows(app.bundleId, level)) return undefined;
    const key = this.questionKey(chat, step);
    const card =
      this.cards.get(key) ??
      this.openCard(chat, key, {
        app,
        level,
        detail: step.says,
        input: request,
      });
    const outcome = await answerInTime(card);
    if (outcome === undefined) {
      this.desktop.keep(chat);
      return this.host.isBotChat(chat)
        ? 'The user has not answered yet, and may take hours. Go on with what does not need this, or end your turn. You are told when they answer, and can then make the same call again.'
        : 'Still waiting for the user to allow this. Call again with the same arguments to keep waiting.';
    }
    if (outcome === 'cancel')
      return `This was taken back before the user answered, so they did not refuse it. Ask again only if you still need it in ${app.name}.`;
    // One answer covers one call, so the first call it reaches takes it.
    const isUnused = this.cards.get(key) === card;
    if (isUnused) this.cards.delete(key);
    if (!outcome.startsWith('proceed'))
      return `The user did not allow this in ${app.name}. Go on without it.`;
    return isUnused || this.allows(app.bundleId, level)
      ? undefined
      : 'The user allowed this once, for another call. Call again to ask them again.';
  }

  /**
   * What makes a later call the same question. A Bot chat can come back to one
   * after a new read, which gives every element another ref, so an element goes
   * by its name there, as on the card, where its window has only one of that name.
   */
  private questionKey(chat: string, step: Step): string {
    const { ref, request, ...rest } = step;
    const read = this.snapshots.get(chat)?.get(step.app.bundleId);
    const namesakes = [...(read?.labels.values() ?? [])].filter((label) => label === step.label);
    const goesByName =
      this.host.isBotChat(chat) && step.label?.startsWith('"') === true && namesakes.length === 1;
    return JSON.stringify([
      chat,
      goesByName
        ? { ...rest, request: { ...request, ref: undefined }, window: read?.windowId }
        : { ref, request, ...rest },
    ]);
  }

  /** Asks the user. The answer is kept a while for the call that asks the same again. */
  private openCard(chat: string, key: string, { input, level, ...shown }: Question): Card {
    const { app } = shown;
    const requestId = nextInteractionRequestId();
    const closed = new AbortController();
    const ask = async (): Promise<PermissionOutcome> => {
      const outcome = await this.host.interactionsFor(chat).requestApproval({
        request: {
          appSessionId: chat,
          requestId,
          kind: 'mcp',
          title: `Use ${app.name}`,
          canAlwaysAllow: true,
          raw: { toolName: COMPUTER_USE_TOOL, input },
          ...shown,
          app: { ...app, level },
        },
        confirmationType: COMPUTER_USE_CONFIRMATION,
        signal: closed.signal,
        // The level keeps a lasting answer, so a chat's own grant must never match again.
        signature: requestId,
      });
      // Settings answered it: a no, unless the level allows it now.
      if (closed.signal.aborted)
        return this.allows(app.bundleId, level) ? 'proceed_once' : 'refuse';
      // An Allow once, such as a Project's own, says nothing about later calls.
      if (outcome === 'proceed_always' && !this.allows(app.bundleId, level))
        await this.setLevel({ ...app, level });
      if (outcome === 'refuse' && this.requests.delete(key)) this.host.changed();
      return outcome;
    };
    const card: Card = {
      chat,
      requestId,
      bundleId: app.bundleId,
      level,
      answer: ask(),
      waiting: 0,
      closed,
    };
    this.cards.set(key, card);
    const forget = () => {
      if (this.cards.get(key) === card) this.cards.delete(key);
      this.host.released();
    };
    card.answer.then((outcome) => {
      // A stopped turn cancels its card, which says nothing about the next turn.
      const isBotYes = outcome.startsWith('proceed') && this.host.isBotChat(chat);
      if (outcome === 'cancel') forget();
      else setTimeout(forget, isBotYes ? BOT_YES_KEPT_MS : ANSWER_KEPT_MS).unref();
    }, forget);
    return card;
  }

  private async perform(chat: string, step: Step): Promise<ToolHandlerResult> {
    const { app, request } = step;
    const { action, text, surface } = request;
    const target = ['--app', app.bundleId];
    const ref = () => required(step.ref, 'ref');
    const last = this.lastSteps.get(chat);
    const isSameApp = last?.app.bundleId === app.bundleId;
    const lastRef = isSameApp && !request.window ? last.ref : undefined;
    this.lastSteps.set(chat, { app, ref: step.ref ?? lastRef });
    const act = async (args: string[], input?: string) => {
      const windowId = this.snapshots.get(chat)?.get(app.bundleId)?.windowId;
      const target = step.ref && windowId ? { ref: step.ref, windowId } : undefined;
      const result = await this.desktop.run(chat, args, { input, target });
      return acted(step.says, result);
    };
    switch (action) {
      case 'read': {
        const read = async (part: string[]) => {
          const data = await this.desktop.run(chat, ['snapshot', '--compact', ...part]);
          const snapshot = readSnapshot(data, surface);
          this.remember(chat, app, snapshot);
          return snapshot.text;
        };
        const inSurface = surface ? ['--surface', surface] : [];
        if (step.ref) return read([...target, '--root', step.ref, ...inSurface]);
        // Menus belong to the app, everything else to one of its windows.
        if (surface === 'menubar' || surface === 'menu') return read([...target, ...inSurface]);
        const { window, others } = await this.windowFor(chat, app, request.window);
        const text = await read(['--window-id', window.id, ...inSurface]);
        return others.length
          ? `${text}\nOther windows: ${others.map(windowLabel).join(', ')}`
          : text;
      }
      case 'screenshot': {
        const { window } = await this.windowFor(chat, app, request.window);
        const { data } = await this.desktop.screenshot(window.id, 'jpeg');
        return { content: [{ type: 'image', data, mimeType: 'image/jpeg' }] };
      }
      case 'launch':
        return act(['launch', ...target]);
      case 'click':
        return act(['click', ref()]);
      case 'right_click':
        return act(['right-click', ref()]);
      case 'select':
        return act(['select', ref(), '--', required(text, 'text')]);
      case 'scroll': {
        const { direction = 'down', amount = 3 } = request;
        return act(['scroll', ref(), '--direction', direction, '--amount', String(amount)]);
      }
      case 'set_value':
        return act(['set-value', ref(), '--stdin'], required(text, 'text'));
      case 'type':
        return act(['type', ref(), '--stdin'], required(text, 'text'));
      case 'press':
        return act(['press', ...target, '--', required(request.key, 'key')]);
    }
  }

  /** The window a call is for: the one it names, the one read last, or the front one. */
  private async windowFor(
    chat: string,
    app: Target,
    asked?: string,
  ): Promise<{ window: AppWindow; others: AppWindow[] }> {
    const windows = await this.desktop.windows(app.bundleId);
    const find = (wanted?: string) => windows.find(({ id }) => id === wanted);
    const window = asked
      ? find(asked)
      : (find(this.snapshots.get(chat)?.get(app.bundleId)?.windowId) ?? windows.at(0));
    if (!window)
      throw new Error(
        windows.length
          ? `${app.name} has no window ${String(asked)}. It has ${windows.map(windowLabel).join(', ')}.`
          : `${app.name} has no open window.`,
      );
    return { window, others: windows.filter((other) => other !== window) };
  }

  // A part read by its ref adds to its snapshot instead of replacing it.
  private remember(chat: string, app: Target, snapshot: Snapshot): void {
    const read = this.snapshots.get(chat) ?? new Map<string, Snapshot>();
    this.snapshots.set(chat, read);
    const previous = read.get(app.bundleId);
    // A menu has no window of its own, and leaves the chat in the one it was in.
    snapshot.windowId ??= previous?.windowId;
    if (previous?.id === snapshot.id)
      snapshot.labels = new Map([...previous.labels, ...snapshot.labels]);
    read.set(app.bundleId, snapshot);
  }

  // Looked up in what this chat read of this app, so a ref can never reach another.
  private qualifiedRef(chat: string, app: Target, ref: string): string {
    const snapshot = this.snapshots.get(chat)?.get(app.bundleId);
    if (!snapshot?.labels.has(ref))
      throw new Error(
        `${ref} is not in the latest read of ${app.name}. Read it again to get refs.`,
      );
    return `@${snapshot.id}:${ref}`;
  }
}

/** The user's answer, or undefined when it takes longer than a call can wait. */
async function answerInTime(card: Card): Promise<PermissionOutcome | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, APPROVAL_WAIT_MS, undefined);
  });
  card.waiting += 1;
  try {
    return await Promise.race([card.answer, late]);
  } finally {
    card.waiting -= 1;
    clearTimeout(timer);
  }
}

function required(value: string | undefined, field: string): string {
  if (value === undefined) throw new Error(`${field}: needed for this action.`);
  return value;
}

function isRefusal(error: unknown): error is AgentDesktopError {
  return error instanceof AgentDesktopError && error.code === 'PERM_DENIED';
}

function windowLabel({ id, title }: AppWindow): string {
  return title ? `${id} ${JSON.stringify(title)}` : id;
}

function isNamed({ name, bundleId }: Target, asked: string): boolean {
  return [name, bundleId].some((known) => known.toLowerCase() === asked.toLowerCase());
}

/** Apps only the user may use, DROIDEX's own window in a development run included. */
function isOffLimits(bundleId: string, running: RunningApp[]): boolean {
  return (
    isUserOnlyApp(bundleId) ||
    running.some((app) => app.bundleId === bundleId && app.pid === process.ppid)
  );
}

/** An app by the name people use for it: "chrome" is Google Chrome. */
async function findApp(asked: string, running: RunningApp[]): Promise<Target | undefined> {
  for (const name of [asked, `Google ${asked}`, `Microsoft ${asked}`]) {
    const app = running.find((target) => isNamed(target, name)) ?? (await installedApp(name));
    if (app) return app;
  }
  return undefined;
}

// AppleScript could also answer this, but asks the user to pick an app when it
// finds none.
async function installedApp(name: string): Promise<Target | undefined> {
  if (name !== basename(name)) return undefined;
  for (const folder of APP_FOLDERS) {
    const app = join(folder, `${name}.app`);
    const plist = join(app, 'Contents/Info.plist');
    if (!existsSync(plist)) continue;
    const { stdout } = await execFileAsync('/usr/bin/plutil', [
      ...['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist],
    ]);
    // The disk finds an app in any case, and knows how its name is written.
    return { name: basename(realpathSync.native(app), '.app'), bundleId: stdout.trim() };
  }
  return undefined;
}

/**
 * What the agent did, by name, so that a wrong ref shows, and the parts of the
 * result that tell what it changed. What it typed is left out.
 */
function acted(described: string, result: unknown): string {
  const [step] = described.split('\n');
  const { post_state: state, surfaces: opened, effect } = actedSchema.parse(result);
  const changed = JSON.stringify({ state, opened });
  return [
    `Done: ${step}.`,
    changed === '{}' ? '' : changed,
    // Many clicks that work show nothing the program can see, so this is no failure.
    effect === 'not_observed' ? 'No change seen yet: read the app before you rely on it.' : '',
  ]
    .filter(Boolean)
    .join(' ');
}
