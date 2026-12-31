import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type {
  AutomaticSessionLaunch,
  SessionCreateCommand,
  SteeredReportDelivery,
} from '../SessionLifecycle.js';
import { randomUUID } from 'node:crypto';
import { appPromptDisplayFromText } from '../appPrompt.js';
import type { SessionManager } from '../SessionManager.js';
import type { ScheduledTurnOptions } from '../SessionLifecycle.js';
import type { ProjectRole } from './projectMcpPolicy.js';
import {
  catalogModel,
  type Autonomy,
  type ContextWindowTokens,
  type DroidProfile,
  type ModelInfo,
  type PermissionRequest,
  type ProviderKind,
  type ProviderStatus,
  type ReasoningEffort,
  type ServerEvent,
  type SessionSummary,
} from '@droidex/protocol';

/** Everything a chat DROIDEX starts on its own is opened with. */
export interface ChatLaunch {
  startedBy?: SessionSummary['startedBy'];
  teammate?: SessionSummary['teammate'];
  droidProfile?: DroidProfile;
  title: string;
  prompt: string;
  provider: ProviderKind;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  ultracode?: boolean;
  fastMode?: boolean;
  contextWindowTokens?: ContextWindowTokens;
  autonomy: Autonomy;
  cwd?: string;
  /** Opens it as a Design session on this canvas. */
  canvas?: SessionCreateCommand['canvas'];
}

/**
 * A chat with the Project tools for its role. Its first prompt is what its
 * bind returns, once the chat has an id.
 */
export type ProjectLaunch = Omit<ChatLaunch, 'prompt' | 'startedBy' | 'teammate'> & {
  project: ProjectRole;
};

export interface ProjectPort {
  get(appSessionId: string): SessionSummary | undefined;
  /** What each provider can run right now, so a start cannot name a model that is not there. */
  catalog(): Promise<ProviderStatus[]>;
  /** Null means capacity refused the start; undefined means the open was withdrawn. */
  create(
    input: ChatLaunch,
    bind: (session: SessionSummary) => Promise<void>,
    appSessionId?: string,
  ): Promise<SessionSummary | null | undefined>;
  /** As `create`, and the first turn's receipt says whether the runtime took the bind's prompt. */
  open(
    input: ProjectLaunch,
    bind: (session: SessionSummary) => Promise<string>,
    isCurrent: () => boolean,
  ): Promise<{ session: SessionSummary; receipt: AutomationDeliveryReceipt } | null | undefined>;
  deliver(
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
    options?: ScheduledTurnOptions,
  ): Promise<AutomationDeliveryReceipt>;
  /** Whether the conversation is waiting on a permission request. */
  awaitingApproval(appSessionId: string): boolean;
  pendingApproval(appSessionId: string, requestId?: string): PermissionRequest | undefined;
  /** Whether its runtime is open; an idle one is released to save memory. */
  isLive(appSessionId: string): boolean;
  /** Hands a prompt to the turn a chat is running, as the user's Steer does, or,
      when `now`, stops that turn so the prompt runs next. False when no turn took it. */
  steer(
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
    now: boolean,
    delivery?: SteeredReportDelivery,
  ): Promise<boolean>;
}

interface Launch {
  bind?: (session: SessionSummary) => Promise<void>;
  project?: ProjectRole;
  session?: SessionSummary;
  error?: string;
}

/** Correlates session creation and commits membership before the first provider turn. */
export class ProjectSessions implements ProjectPort {
  private readonly launching = new Map<string, Launch>();
  onWorkerStop?: (appSessionId: string) => Promise<void>;

  constructor(private readonly host: SessionManager) {}

  get(appSessionId: string): SessionSummary | undefined {
    return this.host.registry.resolveSummary(appSessionId);
  }

  catalog(): Promise<ProviderStatus[]> {
    return this.host.providerCatalog();
  }

  async create(
    input: ChatLaunch,
    bind: Launch['bind'],
    appSessionId?: string,
    checkStarter?: () => void,
  ): Promise<SessionSummary | null | undefined> {
    const { prompt, startedBy, ...settings } = input;
    const launch: Launch = { bind };
    const created = await this.launch(
      settings,
      prompt,
      launch,
      appSessionId,
      startedBy ? { startedBy, checkStarter } : undefined,
    );
    if (!created) return created;
    // Admission can close after the bind (a shutdown, a cancelled resume),
    // and that path reports no error at all. Its cleanup can leave a
    // historical row behind, so the question is whether the conversation is
    // open, not whether the manager has heard of it.
    if (launch.session && !this.host.registry.getLive(launch.session.appSessionId))
      return undefined;
    return launch.session;
  }

  async open(
    input: ProjectLaunch,
    bind: (session: SessionSummary) => Promise<string>,
    isCurrent: () => boolean,
  ): Promise<{ session: SessionSummary; receipt: AutomationDeliveryReceipt } | null | undefined> {
    const { project, reasoningEffort: asked, ...rest } = input;
    const reasoningEffort = effortFor(await this.modelRow(rest), asked);
    // The lead may have been replaced while the catalog was read.
    if (!isCurrent()) return undefined;
    const settings = { ...rest, ...(reasoningEffort ? { reasoningEffort } : {}) };
    let prompt: string | undefined;
    let receipt: Promise<AutomationDeliveryReceipt> | undefined;
    const launch: Launch = {
      bind: async (session) => {
        prompt = await bind(session);
      },
      project,
    };
    const created = await this.launch(settings, '', launch, undefined, {
      firstTurn: {
        prompt: () => prompt,
        isCurrent,
        dispatched: (dispatched) => {
          receipt = dispatched;
        },
      },
    });
    if (!created) return created;
    // Admission closed between the bind and the first turn; the chat never ran.
    if (!launch.session || !receipt) return undefined;
    return { session: launch.session, receipt: await receipt };
  }

  /** Opens a chat that waits for its first message, on a runtime another idle one may give up. */
  async openIdle(chat: Omit<ChatLaunch, 'prompt'>, appSessionId: string): Promise<void> {
    await this.host.lifecycle.makeAutomaticRuntimeRoom(appSessionId);
    if (!(await this.launch(chat, '', {}, appSessionId, {})))
      throw new Error(
        'DROIDEX already has as many chats open as it opens on its own. Try again once one finishes.',
      );
  }

  /** Opens a reserved Bot child through the same create-error correlation as Project chats. */
  async createBotChild(
    command: SessionCreateCommand,
    appSessionId: string,
    launch: AutomaticSessionLaunch,
  ): Promise<boolean> {
    return (await this.createTracked(command, {}, appSessionId, launch)) === true;
  }

  /** The catalog row of the model a Project chat runs on, when the catalog lists it. */
  async modelRow({
    provider,
    modelId,
    droidProfile,
  }: Pick<ProjectLaunch, 'provider' | 'modelId' | 'droidProfile'>): Promise<ModelInfo | undefined> {
    // An Alt profile can offer models the main catalog does not list.
    const alt = provider === 'droid' && droidProfile ? this.host.altModels(droidProfile) : [];
    const main = (await this.catalog()).find((status) => status.provider === provider)?.models;
    return catalogModel([...alt, ...(main ?? [])], modelId);
  }

  /** Null when capacity refused the start. */
  private async launch(
    settings: Omit<ChatLaunch, 'prompt' | 'startedBy'>,
    goal: string,
    launch: Launch,
    appSessionId?: string,
    automaticLaunch?: AutomaticSessionLaunch,
  ): Promise<true | null> {
    // A launch is found again by its clientRef, so each one gets its own.
    const command = {
      ...settings,
      type: 'session.create' as const,
      clientRef: `project:${randomUUID()}`,
      goal,
      sessionPurpose: 'chat' as const,
      interactionMode: 'auto' as const,
    };
    return this.createTracked(command, launch, appSessionId, automaticLaunch);
  }

  private async createTracked(
    command: SessionCreateCommand,
    launch: Launch,
    appSessionId?: string,
    automaticLaunch?: AutomaticSessionLaunch,
  ): Promise<true | null> {
    const { clientRef } = command;
    this.launching.set(clientRef, launch);
    try {
      if (!(await this.host.lifecycle.createAutomatic(command, appSessionId, automaticLaunch)))
        return null;
      if (launch.error) throw new Error(launch.error);
      return true;
    } finally {
      this.launching.delete(clientRef);
    }
  }

  /** The Project role a chat still opening was launched with. */
  launchRole(clientRef: string): ProjectRole | undefined {
    return this.launching.get(clientRef)?.project;
  }

  async beforeFirstTurn(session: SessionSummary, clientRef: string): Promise<void> {
    const launch = this.launching.get(clientRef);
    if (!launch) return;
    await launch.bind?.(session);
    launch.session = session;
  }

  observe(event: ServerEvent): void {
    if (event.type !== 'error' || !event.clientRef) return;
    const launch = this.launching.get(event.clientRef);
    if (launch) launch.error = event.message;
  }

  deliver(
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
    options?: ScheduledTurnOptions,
  ) {
    return this.host.lifecycle.deliverScheduled(appSessionId, prompt, isCurrent, options);
  }

  isLive(appSessionId: string): boolean {
    return this.host.registry.getLive(appSessionId) !== undefined;
  }

  /** The steers a chat has not taken yet, whole: its summary lists them shortened. */
  pendingSteers(appSessionId: string): string[] {
    const untaken = this.host.registry.getLive(appSessionId)?.turn.untaken ?? [];
    return untaken.flatMap(({ steerId, text }) =>
      steerId ? [appPromptDisplayFromText(text) ?? text] : [],
    );
  }

  awaitingApproval(appSessionId: string): boolean {
    return this.host.interactions.hasPendingApproval(appSessionId);
  }

  pendingApproval(appSessionId: string, requestId?: string) {
    return this.host.interactions.pendingApproval(appSessionId, requestId);
  }

  steer(
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
    now: boolean,
    delivery?: SteeredReportDelivery,
  ) {
    return this.host.lifecycle.steerRunningTurn(appSessionId, prompt, isCurrent, now, delivery);
  }
}

/**
 * A Project chat runs at the effort it was asked for, else high, and only at
 * a level its model offers. Left unset, the harness would apply its own
 * default, which the user set for some other model.
 */
export function effortFor(
  model: ModelInfo | undefined,
  asked: ReasoningEffort | undefined,
): ReasoningEffort | undefined {
  if (!model) return asked;
  const offered = model.supportedReasoningEfforts ?? [];
  if (!offered.length) return asked ?? model.defaultReasoningEffort;
  const wanted = asked ?? 'high';
  return offered.includes(wanted) ? wanted : model.defaultReasoningEffort;
}

/**
 * The effort a chat takes to another model, by the same rule. A model with no
 * levels takes none: null clears the old model's, as a chat's picker does.
 */
export function switchedEffort(
  model: ModelInfo | undefined,
  current: ReasoningEffort | undefined,
): ReasoningEffort | null | undefined {
  const offersNone =
    model && !model.supportedReasoningEfforts?.length && !model.defaultReasoningEffort;
  return offersNone && current ? null : effortFor(model, current);
}
