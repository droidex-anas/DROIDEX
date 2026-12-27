import { dirname, isAbsolute, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  Autonomy,
  PermissionOutcome,
  SessionInteractionMode,
  SimulatorDevice,
  SimulatorElement,
  SimulatorRequest,
} from '@droidex/protocol';
import { errMsg } from '../errors.js';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { folderInMainCheckout } from '../gitWorktrees.js';
import type { ToolHandlerResult } from '../mcpToolUtils.js';
import { nextInteractionRequestId, type ProviderInteractions } from '../providers/interactions.js';
import type { RequestSimulator } from './desktopSimulatorChannel.js';
import type { SimulatorPermissions } from './simulatorPermissions.js';
import { SIMULATOR_CONFIRMATION, SIMULATOR_RUN_TOOL, SIMULATOR_TOOL } from './simulatorPolicy.js';
import { stepOf, type SimulatorCall } from './simulatorSteps.js';
import { answerWith, buildErrorText, deviceName } from './simulatorText.js';

// Below the shortest tool-call limit a harness enforces (Codex, about 60 s).
const APPROVAL_WAIT_MS = 45_000;
/** How long an answer that came between two calls waits for the second one. */
const ANSWER_KEPT_MS = 60_000;

export interface SimulatorRunCall {
  scheme?: string | undefined;
  app_path?: string | undefined;
  wait?: boolean | undefined;
}

/** What an open chat's agent may do, and where. */
export interface SimulatorChat {
  /** None for a chat outside a project. */
  folder: string | null;
  autonomy: Autonomy;
  mode: SessionInteractionMode;
}

/** What the tools need from the chats they work for. */
export interface SimulatorToolsHost {
  ask: RequestSimulator;
  permissions: SimulatorPermissions;
  chat: (id: string) => SimulatorChat;
  interactionsFor: (chat: string) => ProviderInteractions;
  /** The chats whose agent is at work. */
  workingChats: () => string[];
  /** An allowed folder was added, so Settings is out of date. */
  allowed: () => void;
}

/** What has to be allowed before a call goes on. */
interface Question {
  action: string;
  /** Whose code it runs, or none where no project folder answers for it. */
  folder: string | null;
  asks: string;
  toolName: string;
  input: unknown;
}

/** What every harness's simulator tools run through: the user's rule first, then main. */
export class SimulatorTools {
  /** What the refs of each chat's last read name, for the words of a call. */
  private readonly lastRead = new Map<string, SimulatorElement[]>();
  /** The questions a chat's calls wait on, and the answers kept for a call that asks again. */
  private readonly answers = new Map<string, Promise<PermissionOutcome>>();

  /** The chats whose agent has asked main for something, which a Stop takes back. */
  private readonly asked = new Set<string>();
  /** How often the user has stopped each chat. */
  private readonly stops = new Map<string, number>();

  constructor(private readonly host: SimulatorToolsHost) {}

  async run(chat: string, call: SimulatorRunCall): Promise<ToolHandlerResult> {
    // It says how the build went and never shows the screen, so it needs no yes.
    const waited = call.wait ? await this.ask(chat, { action: 'wait' }) : undefined;
    // Models also ask to wait on their first call, when there is nothing to wait for yet.
    const answer = waited?.run ? waited : await this.startRun(chat, call);
    if (typeof answer === 'string') return answer;
    const { run } = answer;
    const since = waited?.run
      ? ' It was started earlier: code changed since then is not in it.'
      : '';
    switch (run?.state) {
      case 'building':
        return `Still building ${run.scheme} after ${String(run.seconds)} seconds. Call ${SIMULATOR_RUN_TOOL} with wait: true to go on waiting.`;
      case 'choose':
        return `This project has several apps. Call ${SIMULATOR_RUN_TOOL} again with one of these as scheme: ${run.schemes.join(', ')}.`;
      case 'failed':
        return failure(`The build failed.${since}\n${run.errors.map(buildErrorText).join('\n')}`);
      case 'cancelled':
        return failure('The build was stopped.');
      case 'running':
        return answerWith(
          `${call.app_path ? 'Opened' : 'Built'} ${run.app.name}${call.app_path ? '' : ' and opened it'}.${since}${since && ` Call ${SIMULATOR_TOOL} with read to see its screen.`}`,
          answer,
        );
      case undefined:
        throw new Error('The simulator did not say how the run went.');
    }
  }

  async act(chat: string, call: SimulatorCall): Promise<ToolHandlerResult> {
    const { action } = call;
    // Worded now, while the refs are the ones the agent has read.
    const step = stepOf(call, this.lastRead.get(chat));
    const refusal = await this.refusal(chat, {
      action,
      folder: this.host.chat(chat).folder,
      asks: step.asks,
      toolName: SIMULATOR_TOOL,
      input: call,
    });
    if (refusal) return refusal;
    const answer = await this.ask(chat, step.request);
    const { devices, state } = answer;
    if (devices) return devicesText(chat, devices);
    if (action === 'attach' && state.device)
      return `Attached ${deviceName(state.device)} [${state.device.udid}].`;
    const isUnseen = call.then_read && !answer.elements && !answer.picture;
    return answerWith(
      [step.done, isUnseen && 'The screen could not be read after it.'].filter(Boolean).join(' '),
      answer,
    );
  }

  closeChat(chat: string): void {
    this.lastRead.delete(chat);
  }

  /** A stopped turn takes the build its agent started with it, and the calls that have not begun. */
  stopRun(chat: string): void {
    this.stops.set(chat, (this.stops.get(chat) ?? 0) + 1);
    if (!this.asked.has(chat)) return;
    this.host.ask(chat, { action: 'stop' }).catch((error: unknown) => {
      console.warn(`Could not stop what an agent does in the simulator: ${errMsg(error)}`);
    });
  }

  private async startRun(chat: string, { scheme, app_path: appPath }: SimulatorRunCall) {
    const { folder } = this.host.chat(chat);
    if (!folder && (!appPath || !isAbsolute(appPath)))
      throw new Error(
        'This chat has no project folder to build. Give app_path, the whole path of a built .app.',
      );
    const from = folder ?? dirname(appPath ?? '');
    // Where it really is, so that what is opened is what was allowed.
    const app = appPath && canonicalPath(resolve(from, appPath));
    // An app in the simulator is a program on this Mac, and the folder answers only for its own.
    const isOwn = !app || pathWithin(canonicalPath(from), app);
    const refusal = await this.refusal(chat, {
      action: 'run',
      folder: isOwn ? folder : null,
      asks: app
        ? `Open an app in the simulator, which runs it on this Mac\n${app}`
        : `Build and run ${scheme ?? 'the app'} in the simulator, which runs the project's own scripts on this Mac\n${from}`,
      toolName: SIMULATOR_RUN_TOOL,
      input: { scheme, app_path: appPath },
    });
    if (refusal) return refusal;
    return this.ask(chat, {
      action: 'run',
      folder: from,
      ...(scheme ? { scheme } : {}),
      ...(app ? { appPath: app } : {}),
    });
  }

  private async ask(chat: string, request: SimulatorRequest) {
    const checkWanted = this.wanted(chat);
    const picksDevice = request.action === 'run' || request.action === 'attach';
    this.asked.add(chat);
    const answer = await this.host.ask(
      chat,
      picksDevice ? { ...request, working: this.host.workingChats() } : request,
    );
    // A late answer says nothing about what the chat has begun since.
    checkWanted();
    if (answer.elements) this.lastRead.set(chat, answer.elements);
    return answer;
  }

  /** Checks, after a wait, that the turn that asked was not stopped in the meantime. */
  private wanted(chat: string): () => void {
    const stops = this.stops.get(chat);
    return () => {
      if (this.stops.get(chat) !== stops) throw new Error('The user stopped this.');
    };
  }

  /** What to tell the agent instead of acting, or undefined when it may act. */
  private async refusal(chat: string, question: Question): Promise<string | undefined> {
    const checkWanted = this.wanted(chat);
    const { action, asks, input } = question;
    // Chats of one project often each work in a worktree of their own.
    const folder = question.folder && (await folderInMainCheckout(question.folder));
    checkWanted();
    const { autonomy, mode } = this.host.chat(chat);
    if (this.host.permissions.mayUse(autonomy, mode, action, folder)) return undefined;
    // While the agent plans, and for what no folder answers for, a yes is for this one call.
    const forGood = mode === 'spec' ? null : folder;
    // A Stop takes back a yes that no call has used yet.
    const key = JSON.stringify([chat, this.stops.get(chat), forGood ?? [asks, input]]);
    const answer = this.answers.get(key) ?? this.openCard(chat, key, question, forGood);
    const outcome = await Promise.race([
      answer,
      delay(APPROVAL_WAIT_MS, undefined, { ref: false }),
    ]);
    if (outcome === undefined)
      return 'Still waiting for the user to allow this. Call again with the same arguments to keep waiting.';
    if (outcome === 'cancel')
      return 'This was taken back before the user answered, so they did not refuse it. Ask again only if you still need it.';
    checkWanted();
    // One answer covers one call, so the first call it reaches takes it.
    const isUnused = this.answers.get(key) === answer;
    if (isUnused) this.answers.delete(key);
    if (!outcome.startsWith('proceed')) return 'The user did not allow this. Go on without it.';
    if (forGood && this.host.chat(chat).mode === 'spec')
      return 'The chat went to planning before the user answered. Call again to ask them for this one call.';
    return isUnused || outcome === 'proceed_always'
      ? undefined
      : 'The user allowed this once, for another call. Call again to ask them again.';
  }

  /** Asks the user, for good when `folder` is given. */
  private openCard(
    chat: string,
    key: string,
    { asks, toolName, input }: Question,
    folder: string | null,
  ): Promise<PermissionOutcome> {
    const requestId = nextInteractionRequestId();
    const ask = async () => {
      const outcome = await this.host.interactionsFor(chat).requestApproval({
        request: {
          appSessionId: chat,
          requestId,
          kind: 'mcp',
          raw: { toolName, input },
          ...(folder
            ? {
                title: 'Let agents build and use this app in the simulator',
                detail:
                  "Building runs the project's own scripts on this Mac, which an agent could have edited. Saying yes trusts agents to run code from this folder.",
                canAlwaysAllow: true,
                simulatorFolder: folder,
              }
            : { title: 'Use the iOS Simulator', detail: asks, canAlwaysAllow: false }),
        },
        confirmationType: SIMULATOR_CONFIRMATION,
        // The folder keeps a lasting answer, so a chat's own grant must never match again.
        signature: requestId,
      });
      if (folder && outcome === 'proceed_always') {
        await this.host.permissions.allow(folder);
        this.host.allowed();
      }
      return outcome;
    };
    const answer = ask();
    this.answers.set(key, answer);
    const forget = () => {
      if (this.answers.get(key) === answer) this.answers.delete(key);
    };
    answer.then((outcome) => {
      // A stopped turn cancels its card, which says nothing about the next turn.
      if (outcome === 'cancel') forget();
      else setTimeout(forget, ANSWER_KEPT_MS).unref();
    }, forget);
    return answer;
  }
}

function devicesText(chat: string, devices: (SimulatorDevice & { usedBy?: string })[]): string {
  if (!devices.length)
    return 'This Mac has no simulators. The user can add one in the Simulator pane.';
  const lines = devices.map((device) => {
    const user = device.usedBy && (device.usedBy === chat ? 'this chat' : 'another chat');
    return `${deviceName(device)} [${device.udid}] ${device.state}${user ? `, used by ${user}` : ''}`;
  });
  return lines.join('\n');
}

const failure = (text: string): ToolHandlerResult => ({
  isError: true,
  content: [{ type: 'text', text }],
});
