import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type {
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
  type AppWindow,
  type RunningApp,
} from './agentDesktop.js';
import { AppLevels, isUserOnlyApp, levelAllows } from './appLevels.js';
import { COMPUTER_USE_CONFIRMATION, COMPUTER_USE_TOOL } from './computerUsePolicy.js';
import { readSnapshot, type Snapshot } from './snapshotText.js';

const execFileAsync = promisify(execFile);
// Below the shortest tool-call limit a harness enforces (Codex, about 60 s).
const APPROVAL_WAIT_MS = 45_000;
/** How long an answer that came between two calls waits for the second one. */
const ANSWER_KEPT_MS = 60_000;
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

/** What a card asks, and what its answer changes before the agent hears it. */
interface Question extends Pick<PermissionRequest, 'detail' | 'access'> {
  app: { bundleId: string; name: string };
  input: unknown;
  /** Closes the card when it was answered elsewhere. */
  signal?: AbortSignal;
  answered: (outcome: PermissionOutcome) => Promise<void>;
}

/** One call, tied to the element it named when it was made, whatever is read later. */
interface Step {
  app: Target;
  request: AppRequest;
  ref?: string | undefined;
}

/** What computer use needs from the chats it works for. */
export interface ComputerUseHost {
  interactionsFor: (chat: string) => ProviderInteractions;
  /** Who works in a chat, as its cursor says it. */
  agentName: (chat: string) => string;
  /** A level or a proposal changed, so Settings is out of date. */
  changed: () => void;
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
  /** The user's answers to steps above an app's level, asked for and not used yet. */
  private readonly cards = new Map<string, Promise<PermissionOutcome>>();
  /** What each chat asked for and the user has not answered, by its card. */
  private readonly requests = new Map<
    string,
    { proposal: ComputerUseProposal; settled: AbortController }
  >();

  constructor(
    binary: string,
    private readonly host: ComputerUseHost,
    private readonly levels = new AppLevels(),
    stateFolder = join(droidexUserDataDir(), 'computer-use'),
  ) {
    this.desktop = new AgentDesktop(binary, stateFolder, host.agentName);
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
      proposed: [
        // An app has one row, for what was asked last.
        ...new Map(
          [...this.requests.values()].map(({ proposal }) => [proposal.bundleId, proposal]),
        ).values(),
      ],
      running,
    };
  }

  async setLevel(app: ComputerUseApp): Promise<void> {
    if (isUserOnlyApp(app.bundleId)) throw new Error(`Agents can never use ${app.name}.`);
    await this.levels.set(app);
    this.settle(
      ({ bundleId, level }) => bundleId === app.bundleId && levelAllows(app.level, level),
    );
  }

  dismiss(bundleId: string): void {
    this.settle((proposal) => proposal.bundleId === bundleId);
  }

  /** Takes what the user answered out of Settings, and closes the cards that ask it. */
  private settle(isAnswered: (proposal: ComputerUseProposal) => boolean): void {
    for (const [key, { proposal, settled }] of this.requests) {
      if (!isAnswered(proposal)) continue;
      this.requests.delete(key);
      settled.abort();
    }
    this.host.changed();
  }

  /** Asks the user for a level in an app, kept for every chat. It waits in Settings too. */
  async requestAccess(
    chat: string,
    { app: asked, level, reason }: { app: string; level: ComputerUseLevel; reason: string },
  ): Promise<string> {
    const app = await this.resolve(asked, { installed: true });
    const isAllowed = () => levelAllows(this.levels.of(app.bundleId), level);
    if (isAllowed()) return `${app.name} already allows this.`;
    const key = JSON.stringify([chat, app.bundleId, level]);
    let card = this.cards.get(key);
    if (!card) {
      const settled = new AbortController();
      const proposal = { ...app, level, reason, agent: this.host.agentName(chat) };
      this.requests.set(key, { proposal, settled });
      this.host.changed();
      card = this.openCard(chat, key, {
        app,
        access: { level, reason },
        detail: [`Let agents ${GRANTS[level]} ${app.name} in every chat`, reason]
          .filter(Boolean)
          .join('\n'),
        input: { action: 'request_access', app: app.name, level },
        signal: settled.signal,
        answered: async (answer) => {
          if (answer === 'refuse') this.settle((asked) => asked === proposal);
          // An Allow once, such as a Project's own, says nothing about later chats.
          if (answer === 'proceed_always' && !isAllowed()) await this.setLevel({ ...app, level });
        },
      });
    }
    const outcome = await within(APPROVAL_WAIT_MS, card);
    if (isAllowed()) return `${app.name} now allows this, in every chat.`;
    return outcome === 'refuse'
      ? `The user did not allow this. They are asked for each step ${app.name} does not allow.`
      : `${app.name} does not allow this yet. Go on: the user is asked for each step until they allow it.`;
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
    const step = { app, request, ref };
    const refusal = await this.refusal(chat, step);
    if (refusal) return refusal;
    try {
      return await this.perform(chat, step);
    } catch (error) {
      if (isRefusal(error))
        throw new Error(
          `macOS refused: ${error.message}. Ask the user to allow it in DROIDEX Settings > Computer use.`,
          { cause: error },
        );
      throw error;
    }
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
        this.desktop.screenshot(window.id),
        // The element may have gone with the step that used it.
        ref ? this.desktop.pointInWindow(chat, ref, window).catch(() => null) : null,
      ]);
      return { picture: { image: `data:image/jpeg;base64,${data}`, width, height, cursor } };
    } catch (error) {
      // An app whose window has closed has no picture either.
      return { picture: null, isRefused: isRefusal(error) };
    }
  }

  async closeChat(chat: string): Promise<void> {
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
    let app: Target | undefined = running.find((target) => isNamed(target, asked));
    if (!app && installed) app = await installedApp(asked);
    if (!app)
      throw new Error(
        `${asked} is not open. Use launch with its name to open it, or apps to list open apps.`,
      );
    if (isOffLimits(app.bundleId, running))
      throw new Error(`Agents can never use ${app.name}. Ask the user to do this step.`);
    return { name: app.name, bundleId: app.bundleId };
  }

  /** What to tell the agent instead of acting, or undefined when it may act. */
  private async refusal(chat: string, step: Step): Promise<string | undefined> {
    const { app, request } = step;
    const needed = ACTIONS[request.action].level;
    const isAllowed = () => levelAllows(this.levels.of(app.bundleId), needed);
    if (isAllowed()) return undefined;
    const key = JSON.stringify([chat, step]);
    const card =
      this.cards.get(key) ??
      this.openCard(chat, key, {
        app,
        detail: this.describe(chat, step),
        input: request,
        answered: async (answer) => {
          if (answer === 'proceed_always' && !isAllowed())
            await this.setLevel({ ...app, level: needed });
        },
      });
    const outcome = await within(APPROVAL_WAIT_MS, card);
    if (outcome === undefined)
      return 'Still waiting for the user to allow this. Call again with the same arguments to keep waiting.';
    // One answer covers one call, so the first call it reaches takes it.
    const isUnused = this.cards.get(key) === card;
    if (isUnused) this.cards.delete(key);
    if (!outcome.startsWith('proceed'))
      return `The user did not allow this in ${app.name}. Go on without it.`;
    return isUnused || isAllowed()
      ? undefined
      : 'The user allowed this once, for another call. Call again to ask them again.';
  }

  /** Asks the user. The answer is kept a while for the call that asks the same again. */
  private openCard(
    chat: string,
    key: string,
    { input, signal, answered, ...shown }: Question,
  ): Promise<PermissionOutcome> {
    const requestId = nextInteractionRequestId();
    const card = this.host
      .interactionsFor(chat)
      .requestApproval({
        request: {
          appSessionId: chat,
          requestId,
          kind: 'mcp',
          title: `Use ${shown.app.name}`,
          canAlwaysAllow: true,
          raw: { toolName: COMPUTER_USE_TOOL, input },
          ...shown,
        },
        confirmationType: COMPUTER_USE_CONFIRMATION,
        signal,
        // The level keeps a lasting answer, so a chat's own grant must never match again.
        signature: requestId,
      })
      .then(async (outcome) => {
        // Answered in Settings: a no, unless the level now allows it.
        const answer = signal?.aborted ? 'refuse' : outcome;
        await answered(answer);
        return answer;
      });
    this.cards.set(key, card);
    const forget = () => {
      if (this.cards.get(key) === card) this.cards.delete(key);
    };
    card.then((outcome) => {
      // A stopped turn cancels its card, which says nothing about the next turn.
      if (outcome === 'cancel') forget();
      else setTimeout(forget, ANSWER_KEPT_MS).unref();
    }, forget);
    return card;
  }

  private describe(chat: string, { app, request, ref }: Step): string {
    const label = ref && this.snapshots.get(chat)?.get(app.bundleId)?.labels.get(ref.split(':')[1]);
    return ACTIONS[request.action].says(label ? `${label} in ${app.name}` : app.name, request);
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
    const act = async (args: string[], input?: string) =>
      acted(await this.desktop.run(chat, args, input));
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
        const { data } = await this.desktop.screenshot(window.id);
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

/** What a promise resolves to, or undefined when that takes longer. */
async function within<T>(ms: number, promise: Promise<T>): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, ms, undefined);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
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

// AppleScript could also answer this, but asks the user to pick an app when it
// finds none.
async function installedApp(name: string): Promise<Target | undefined> {
  if (name !== basename(name)) return undefined;
  for (const folder of APP_FOLDERS) {
    const plist = join(folder, `${name}.app`, 'Contents/Info.plist');
    if (!existsSync(plist)) continue;
    const { stdout } = await execFileAsync('/usr/bin/plutil', [
      ...['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist],
    ]);
    return { name, bundleId: stdout.trim() };
  }
  return undefined;
}

/** The parts of a result that tell the agent what its action changed. */
function acted(result: unknown): string {
  const { post_state: state, surfaces: opened, effect } = actedSchema.parse(result);
  const changed = JSON.stringify({ state, opened, effect });
  return changed === '{}' ? 'Done.' : `Done. ${changed}`;
}
