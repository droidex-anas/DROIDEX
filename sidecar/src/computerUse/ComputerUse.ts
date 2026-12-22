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
} from '@droidex/protocol';
import { droidexUserDataDir } from '../droidexPaths.js';
import type { ToolHandlerResult } from '../mcpToolUtils.js';
import { nextInteractionRequestId, type ProviderInteractions } from '../providers/interactions.js';
import { AgentDesktop, AgentDesktopError, type RunningApp } from './agentDesktop.js';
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
  select: {
    level: 'click',
    says: (place, { text = '' }) => `Choose an option in ${place}\n${text}`,
  },
  scroll: { level: 'click', says: (place) => `Scroll ${place}` },
  right_click: { level: 'full', says: (place) => `Right-click ${place}` },
  set_value: { level: 'full', says: (place, { text = '' }) => `Type in ${place}\n${text}` },
  type: { level: 'full', says: (place, { text = '' }) => `Type in ${place}\n${text}` },
  press: { level: 'full', says: (place, { key = '' }) => `Press ${key} in ${place}` },
} satisfies Record<string, ActionRule>;

type AppAction = keyof typeof ACTIONS;
export const APP_ACTIONS = Object.keys(ACTIONS) as [AppAction, ...AppAction[]];

export interface AppRequest {
  action: AppAction;
  app: string;
  ref?: string | undefined;
  surface?: string | undefined;
  text?: string | undefined;
  key?: string | undefined;
  direction?: string | undefined;
  amount?: number | undefined;
}

interface Target {
  name: string;
  bundleId: string;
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
  /** The app each chat's agent last worked in, and the element it last acted on there. */
  private readonly lastSteps = new Map<string, { app: Target; ref?: string | undefined }>();
  private readonly approvals = new Map<string, Promise<PermissionOutcome>>();
  /** The latest level asked for in each app, by bundle ID, until the user answers. */
  private readonly proposals = new Map<string, ComputerUseProposal>();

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
    return { type: 'computerUse.apps', apps, proposed: [...this.proposals.values()], running };
  }

  async setLevel(app: ComputerUseApp): Promise<void> {
    if (isUserOnlyApp(app.bundleId)) throw new Error(`Agents can never use ${app.name}.`);
    this.proposals.delete(app.bundleId);
    await this.levels.set(app);
    this.host.changed();
  }

  dismiss(bundleId: string): void {
    this.proposals.delete(bundleId);
    this.host.changed();
  }

  /** Puts a level the agent would like in Settings, where only the user can give it. */
  async propose(
    chat: string,
    { app: asked, level, reason }: { app: string; level: ComputerUseLevel; reason: string },
  ): Promise<string> {
    const app = await this.resolve(asked, { installed: true });
    if (levelAllows(this.levels.of(app.bundleId), level)) return `${app.name} already allows this.`;
    this.proposals.set(app.bundleId, { ...app, level, reason, agent: this.host.agentName(chat) });
    this.host.changed();
    return `Suggested in DROIDEX Settings > Computer use. Until the user accepts, they are asked in the chat for each step ${app.name} does not allow yet.`;
  }

  async listForAgent(): Promise<string> {
    const apps = await this.openApps();
    return apps
      .map(({ name, bundleId }) => `${name} (${bundleId}): ${this.levels.of(bundleId)}`)
      .join('\n');
  }

  async run(chat: string, request: AppRequest): Promise<ToolHandlerResult> {
    const app = await this.resolve(request.app, { installed: request.action === 'launch' });
    const refusal = await this.refusal(chat, app, request);
    if (refusal) return refusal;
    try {
      return await this.perform(chat, app, request);
    } catch (error) {
      if (error instanceof AgentDesktopError && error.code === 'PERM_DENIED')
        throw new Error(
          `macOS refused: ${error.message}. Ask the user to allow it in DROIDEX Settings > Computer use.`,
          { cause: error },
        );
      throw error;
    }
  }

  /** The app a chat's agent last worked in, as it looks now, for the user to watch. */
  async picture(chat: string): Promise<ComputerUsePictureEvent | undefined> {
    const step = this.lastSteps.get(chat);
    if (!step) return undefined;
    const { app, ref } = step;
    const { bundleId } = app;
    const window = { bundleId, windowId: this.snapshots.get(chat)?.get(bundleId)?.windowId };
    // A window that has closed, or a missing macOS permission, leaves no picture.
    const [shot, cursor] = await Promise.all([
      this.desktop.screenshot(window).catch(() => null),
      ref ? this.desktop.pointInWindow(chat, ref, window).catch(() => null) : null,
    ]);
    return {
      type: 'computerUse.picture',
      appSessionId: chat,
      app: app.name,
      agent: this.host.agentName(chat),
      picture: shot && {
        image: `data:image/jpeg;base64,${shot.data}`,
        width: shot.width,
        height: shot.height,
        cursor,
      },
    };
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
    const wanted = asked.toLowerCase();
    let app: Target | undefined = running.find(
      ({ name, bundleId }) => bundleId.toLowerCase() === wanted || name.toLowerCase() === wanted,
    );
    if (!app && installed) app = await installedApp(asked);
    if (!app)
      throw new Error(
        `${asked} is not open. Use launch with its name to open it, or apps to list open apps.`,
      );
    if (isOffLimits(app.bundleId, running))
      throw new Error(`Agents can never use ${app.name}. Ask the user to do this step.`);
    return app;
  }

  /** What to tell the agent instead of acting, or undefined when it may act. */
  private async refusal(
    chat: string,
    app: Target,
    request: AppRequest,
  ): Promise<string | undefined> {
    const needed = ACTIONS[request.action].level;
    if (levelAllows(this.levels.of(app.bundleId), needed)) return undefined;
    const outcome = await this.ask(chat, app, request);
    if (outcome === undefined)
      return 'Still waiting for the user to allow this. Call again with the same arguments to keep waiting.';
    if (outcome === 'proceed_always') await this.setLevel({ ...app, level: needed });
    if (outcome.startsWith('proceed')) return undefined;
    return `The user did not allow this in ${app.name}. Go on without it.`;
  }

  /** The user's answer, or undefined while the card is still open. */
  private async ask(
    chat: string,
    app: Target,
    request: AppRequest,
  ): Promise<PermissionOutcome | undefined> {
    const key = JSON.stringify([chat, request]);
    let answer = this.approvals.get(key);
    if (!answer) {
      answer = this.openCard(chat, app, request).finally(() => {
        setTimeout(() => this.approvals.delete(key), ANSWER_KEPT_MS).unref();
      });
      this.approvals.set(key, answer);
    }
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      answer,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          resolve(undefined);
        }, APPROVAL_WAIT_MS);
      }),
    ]).finally(() => {
      clearTimeout(timer);
    });
    // One answer covers one call.
    if (outcome !== undefined) this.approvals.delete(key);
    return outcome;
  }

  private openCard(chat: string, app: Target, request: AppRequest): Promise<PermissionOutcome> {
    const requestId = nextInteractionRequestId();
    return this.host.interactionsFor(chat).requestApproval({
      request: {
        appSessionId: chat,
        requestId,
        kind: 'mcp',
        title: `Always allow applies to ${app.name} in every chat`,
        detail: this.describe(chat, app, request),
        canAlwaysAllow: true,
        raw: { toolName: COMPUTER_USE_TOOL, input: request },
      },
      confirmationType: COMPUTER_USE_CONFIRMATION,
      // The level keeps an Always allow, so a chat's own grant must never match again.
      signature: requestId,
    });
  }

  private describe(chat: string, app: Target, request: AppRequest): string {
    const label =
      request.ref && this.snapshots.get(chat)?.get(app.bundleId)?.labels.get(request.ref);
    const place = label ? `${label} in ${app.name}` : app.name;
    return ACTIONS[request.action].says(place, request);
  }

  private async perform(
    chat: string,
    app: Target,
    request: AppRequest,
  ): Promise<ToolHandlerResult> {
    const { action, text, surface } = request;
    const target = ['--app', app.bundleId];
    const ref = () => {
      const qualified = this.qualifiedRef(chat, app, request.ref);
      this.lastSteps.set(chat, { app, ref: qualified });
      return qualified;
    };
    if (this.lastSteps.get(chat)?.app.bundleId !== app.bundleId) this.lastSteps.set(chat, { app });
    const act = async (args: string[], input?: string) =>
      acted(await this.desktop.run(chat, args, input));
    switch (action) {
      case 'read': {
        const part = request.ref ? ['--root', ref()] : [];
        const data = await this.desktop.run(chat, [
          ...['snapshot', '--compact', ...target, ...part],
          ...(surface ? ['--surface', surface] : []),
        ]);
        const snapshot = readSnapshot(data);
        this.remember(chat, app, snapshot);
        return snapshot.text;
      }
      case 'screenshot': {
        const { data } = await this.desktop.screenshot(app);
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

  // A part read by its ref adds to its snapshot instead of replacing it.
  private remember(chat: string, app: Target, snapshot: Snapshot): void {
    const read = this.snapshots.get(chat) ?? new Map<string, Snapshot>();
    this.snapshots.set(chat, read);
    const previous = read.get(app.bundleId);
    if (previous?.id === snapshot.id)
      snapshot.labels = new Map([...previous.labels, ...snapshot.labels]);
    read.set(app.bundleId, snapshot);
  }

  // Looked up in this app's own snapshot, so a ref can never reach another app.
  private qualifiedRef(chat: string, app: Target, ref: string | undefined): string {
    const snapshot = this.snapshots.get(chat)?.get(app.bundleId);
    if (!snapshot) throw new Error(`Read ${app.name} first to get refs.`);
    return `@${snapshot.id}:${required(ref, 'ref')}`;
  }
}

function required(value: string | undefined, field: string): string {
  if (value === undefined) throw new Error(`${field}: needed for this action.`);
  return value;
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
