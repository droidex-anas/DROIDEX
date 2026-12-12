import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type { AutomaticSessionLaunch, SteeredReportDelivery } from '../SessionLifecycle.js';
import { randomUUID } from 'node:crypto';
import type { SessionManager } from '../SessionManager.js';
import type { ProjectRole } from './projectMcpPolicy.js';
import type {
  Autonomy,
  ContextWindowTokens,
  DroidProfile,
  PermissionRequest,
  ProviderKind,
  ProviderStatus,
  ReasoningEffort,
  ServerEvent,
  SessionSummary,
} from '@droidex/protocol';

/** Everything a chat DROIDEX starts on its own is opened with. */
export interface ChatLaunch {
  startedBy?: SessionSummary['startedBy'];
  droidProfile?: DroidProfile;
  title: string;
  prompt: string;
  provider: ProviderKind;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  fastMode?: boolean;
  contextWindowTokens?: ContextWindowTokens;
  autonomy: Autonomy;
  cwd?: string;
}

/**
 * A chat with the Project tools for its role. Its first prompt is what its
 * bind returns, once the chat has an id.
 */
export type ProjectLaunch = Omit<ChatLaunch, 'prompt' | 'startedBy'> & {
  project: ProjectRole;
  extraEnv?: Readonly<Record<string, string>>;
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
    wakingProjectLead?: boolean,
  ): Promise<AutomationDeliveryReceipt>;
  /** Whether the conversation is waiting on a permission request. */
  awaitingApproval(appSessionId: string): boolean;
  pendingApproval(appSessionId: string, requestId?: string): PermissionRequest | undefined;
  /** Whether its runtime is open; an idle one is released to save memory. */
  isLive(appSessionId: string): boolean;
  /** Its open runtime, compared by identity: another one means the chat closed or reopened. */
  liveRuntime(appSessionId: string): object | undefined;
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

type Host = Pick<
  SessionManager,
  | 'createAutomaticSession'
  | 'sessionSummary'
  | 'isSessionLive'
  | 'liveRuntime'
  | 'isApprovalPending'
  | 'pendingApproval'
  | 'deliverScheduledMessage'
  | 'providerCatalog'
  | 'steerRunningTurn'
>;

/** Correlates session creation and runs the launcher's bind before the first provider turn. */
export class ProjectSessions implements ProjectPort {
  private readonly launching = new Map<string, Launch>();

  constructor(private readonly host: Host) {}

  get(appSessionId: string): SessionSummary | undefined {
    return this.host.sessionSummary(appSessionId);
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
    if (launch.session && !this.host.isSessionLive(launch.session.appSessionId)) return undefined;
    return launch.session;
  }

  async open(
    input: ProjectLaunch,
    bind: (session: SessionSummary) => Promise<string>,
    isCurrent: () => boolean,
  ): Promise<{ session: SessionSummary; receipt: AutomationDeliveryReceipt } | null | undefined> {
    const { project, extraEnv, ...settings } = input;
    let prompt: string | undefined;
    let receipt: Promise<AutomationDeliveryReceipt> | undefined;
    const launch: Launch = {
      bind: async (session) => {
        prompt = await bind(session);
      },
      project,
    };
    const created = await this.launch(settings, '', launch, undefined, {
      extraEnv,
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

  /** Null when capacity refused the start. */
  private async launch(
    settings: Omit<ChatLaunch, 'prompt' | 'startedBy'>,
    goal: string,
    launch: Launch,
    appSessionId?: string,
    automaticLaunch?: AutomaticSessionLaunch,
  ): Promise<true | null> {
    // A launch is found again by its clientRef, so each one gets its own.
    const clientRef = `project:${randomUUID()}`;
    this.launching.set(clientRef, launch);
    try {
      const command = {
        ...settings,
        type: 'session.create' as const,
        clientRef,
        goal,
        sessionPurpose: 'chat' as const,
        interactionMode: 'auto' as const,
      };
      if (!(await this.host.createAutomaticSession(command, appSessionId, automaticLaunch)))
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
    wakingProjectLead = false,
  ) {
    return this.host.deliverScheduledMessage(appSessionId, prompt, isCurrent, wakingProjectLead);
  }

  isLive(appSessionId: string): boolean {
    return this.host.isSessionLive(appSessionId);
  }

  liveRuntime(appSessionId: string): object | undefined {
    return this.host.liveRuntime(appSessionId);
  }

  awaitingApproval(appSessionId: string): boolean {
    return this.host.isApprovalPending(appSessionId);
  }

  pendingApproval(appSessionId: string, requestId?: string) {
    return this.host.pendingApproval(appSessionId, requestId);
  }

  steer(
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
    now: boolean,
    delivery?: SteeredReportDelivery,
  ) {
    return this.host.steerRunningTurn(appSessionId, prompt, isCurrent, now, delivery);
  }
}
