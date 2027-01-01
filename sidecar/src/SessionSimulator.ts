import { setImmediate } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { ClientCommand, ServerEvent, SimulatorAgents, SimulatorNews } from '@droidex/protocol';
import { errMsg } from './errors.js';
import type { ProviderInteractions } from './providers/interactions.js';
import type { TurnPicture } from './providers/turnAttachments.js';
import { findInCommand } from './pullRequests/openedPullRequests.js';
import type { RequestSimulator } from './simulator/desktopSimulatorChannel.js';
import { SimulatorPermissions } from './simulator/simulatorPermissions.js';
import { deviceName } from './simulator/simulatorText.js';
import { SimulatorTools, type SimulatorChat } from './simulator/simulatorTools.js';

type SettingsCommand = Extract<ClientCommand, { type: `simulator.${string}` }>;

export interface SessionSimulatorDependencies {
  emit: (event: ServerEvent) => void;
  interactionsFor: (appSessionId: string) => ProviderInteractions;
  /** What an open chat's agent may do now, and the project folder it works in, if any. */
  chat: (appSessionId: string) => SimulatorChat | undefined;
  agents: () => SimulatorAgents;
  tell: (news: SimulatorNews) => void;
}

// Looking for Xcode takes a moment, which not every chat that opens is to wait for.
const UNSUPPORTED_MS = 60_000;
// What can begin or end an agent's work, or its wait for the user.
const AGENT_EVENTS = new Set<ServerEvent['type']>([
  'session.updated',
  'session.closed',
  'session.child',
  'approval.requested',
  'question.requested',
  'secret.requested',
  'secret.run_requested',
  'secret.connection_requested',
  'secret.sign_in_requested',
  'interaction.cancelled',
]);
// Not every end of an agent's work comes with an event: a sub-agent's last step can have none.
const AGENTS_MS = 30_000;

// A sleeping app does not answer a command, so one that may be for it wakes it. One that
// is not costs little: the simulator just sleeps later.
const SIMULATOR_COMMAND =
  /simctl|simulator|xcodebuild|udid|\b(ios|idb|axe|maestro|detox|appium|flutter [^;&|\n]*\b(run|drive|attach))\b/i;

/** The iOS Simulator for the chats: its tools, the folders agents may use it for, and its picture for a prompt. */
export class SessionSimulator {
  private readonly permissions = new SimulatorPermissions();
  private readonly tools: SimulatorTools | undefined;
  private isSupported = false;
  private askAgainAt = 0;
  private agents: SimulatorAgents = {};
  private agentsTimer?: NodeJS.Timeout;
  /** The last prompt of each chat that waits for its picture, or for the one before it. */
  private readonly waiting = new Map<string, Promise<unknown>>();

  constructor(
    private readonly ask: RequestSimulator | undefined,
    private readonly d: SessionSimulatorDependencies,
  ) {
    this.tools =
      ask &&
      new SimulatorTools({
        ask,
        permissions: this.permissions,
        interactionsFor: (id) => d.interactionsFor(id),
        chat: (id) => {
          const chat = d.chat(id);
          if (!chat) throw new Error('This chat is no longer open.');
          return chat;
        },
        allowed: () => {
          this.emitFolders();
        },
      });
  }

  /** The tools for a chat that opens, where this Mac can show simulators. */
  async toolsFor(appSessionId: string): Promise<SimulatorTools | undefined> {
    if (!this.ask || !this.tools) return undefined;
    if (!this.isSupported && performance.now() < this.askAgainAt) return undefined;
    try {
      // What is missing can be installed while DROIDEX runs, so only a yes is kept for good.
      this.isSupported ||=
        (await this.ask(appSessionId, { action: 'support' })).support?.ok === true;
      this.askAgainAt = performance.now() + UNSUPPORTED_MS;
    } catch (error) {
      console.warn(`Could not tell whether this Mac can show simulators: ${errMsg(error)}`);
    }
    return this.isSupported ? this.tools : undefined;
  }

  observe(event: ServerEvent): void {
    if (AGENT_EVENTS.has(event.type)) this.agentsChanged();
    if (event.type !== 'event.appended' || event.event.kind !== 'tool_call') return;
    const { appSessionId, toolName, toolArgs } = event.event;
    if (!this.ask) return;
    if (SIMULATOR_COMMAND.test(toolName ?? '') || findInCommand(toolArgs, SIMULATOR_COMMAND))
      this.d.tell({ type: 'simulator.used', appSessionId });
  }

  /** For when a chat's agent may have begun or ended its work. */
  agentsChanged(): void {
    if (!this.ask) return;
    clearTimeout(this.agentsTimer);
    const agents = this.d.agents();
    if (!isDeepStrictEqual(agents, this.agents)) this.d.tell({ type: 'simulator.agents', agents });
    this.agents = agents;
    if (Object.keys(agents).length === 0) return;
    this.agentsTimer = setTimeout(() => {
      this.agentsChanged();
    }, AGENTS_MS).unref();
  }

  async handle(cmd: SettingsCommand): Promise<void> {
    if (cmd.type === 'simulator.folders.remove') await this.permissions.remove(cmd.folder);
    this.emitFolders();
  }

  /**
   * Sends a prompt the user wrote with the picture of the chat's simulator, when it
   * is showing and they left it in. Prompts go in the order they were written.
   */
  async sendWithPicture(
    appSessionId: string,
    isWanted: boolean,
    send: (picture?: TurnPicture) => Promise<void>,
  ): Promise<void> {
    const before = this.waiting.get(appSessionId);
    const picture = isWanted && this.ask ? this.takePicture(appSessionId, this.ask) : undefined;
    if (!before && !picture) return send();
    const ready = Promise.all([picture, before]);
    this.waiting.set(appSessionId, ready);
    const [taken] = await ready;
    if (this.waiting.get(appSessionId) === ready) this.waiting.delete(appSessionId);
    return send(taken);
  }

  /** Resolves once the chat has every prompt sent before now, so that one can be taken back. */
  async allSent(appSessionId: string): Promise<void> {
    const waiting = this.waiting.get(appSessionId);
    if (!waiting) return;
    await waiting;
    // The chat admits a prompt over a few steps, which a next command would come after.
    await setImmediate();
  }

  /** None when no simulator is showing. A picture that cannot be taken never holds the prompt back. */
  private async takePicture(
    appSessionId: string,
    ask: RequestSimulator,
  ): Promise<TurnPicture | undefined> {
    try {
      const { picture, app, state } = await ask(appSessionId, { action: 'prompt_picture' });
      if (!picture || !state.device) return undefined;
      // The app chose its name, which must not read as anything but a name.
      const shown = app
        ? `app ${JSON.stringify(app.name.replace(/[<>]/g, ''))}`
        : 'on the Home Screen';
      return {
        about: `The user's iOS Simulator as they sent this: ${deviceName(state.device)}, ${shown}. When they say "this" or name something on a screen, it is most likely this. If you cannot see its picture, the simulator tool's read action lists what is on it.`,
        data: picture.data,
        mimeType: picture.mimeType,
      };
    } catch (error) {
      console.warn(`Sent a prompt without the simulator's picture: ${errMsg(error)}`);
      return undefined;
    }
  }

  stopRun(appSessionId: string): void {
    this.tools?.stopRun(appSessionId);
  }

  closeChat(appSessionId: string): void {
    this.tools?.closeChat(appSessionId);
  }

  private emitFolders(): void {
    this.d.emit({ type: 'simulator.folders', folders: this.permissions.list() });
  }
}
