import { randomUUID } from 'node:crypto';
import { lstat, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  mapHarnesses,
  harnessDefinition,
  PROJECT_HARNESSES,
  catalogModel,
  type DroidProfile,
  type PermissionOutcome,
  type PermissionRequest,
  type ProjectLead,
  type ProjectToolSet,
  type ProjectView,
  type ProviderKind,
  type ProviderStatus,
  type ServerEvent,
  type SessionQuestion,
  type SessionSummary,
  type TranscriptEvent,
} from '@droidex/protocol';

import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { droidHome, enabledDroidProfiles } from '../droidProfiles.js';
import { isApprovalOutcome } from '../permissionOutcomes.js';
import { git } from '../gitWorktrees.js';
import type { LibraryService } from '../library/LibraryService.js';
import type { PrWatchPort } from '../pullRequests/prWatchTools.js';
import type { PrWatchService } from '../pullRequests/PrWatchService.js';
import { sessionFilePath } from '../history.js';
import { hasDroidLogin } from '../providers/droid/droidLogin.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { readProviderTranscript } from '../providers/ProviderTranscriptFile.js';
import type { SessionManager } from '../SessionManager.js';
import { parseTranscriptLines } from '../sessionTranscript.js';
import { failureOffer, moveChoices } from './failureOffers.js';
import { parseBrief, parsePlan, parseTeamRouting, PROJECT_PROSE_GUIDE } from './formats.js';
import {
  checkedOutBranch,
  classifyApproval,
  singleShellCommand,
  withoutOwnFolder,
  type ApprovalGate,
} from './gateApproval.js';
import { defaultBranches, pullRequestMergeTarget } from './gateNet.js';
import { classifyHarnessFailure, type HarnessFailure } from './harnessFailures.js';
import { launchWorker, staleReason, workerModel, type LeadToolPort } from './leadTools.js';
import { parsePortRange, portRangeEnv, PortRanges, type PortRange } from './portRanges.js';
import type { ProjectRole } from './projectMcpPolicy.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import {
  projectToolRole,
  projectToolSet,
  roleByMembership,
  type ProjectSessionRef,
  type ProjectSessionTools,
  type WorkerPortUse,
} from './projectSessionTools.js';
import { workerFolder } from './projectFolder.js';
import {
  workersOf,
  checkReview,
  checkTaskOrder,
  NEW_LEAD,
  type NewProject,
  type ProjectService,
} from './ProjectService.js';
import { errorMessage } from './projectTools.js';
import { ProjectWakeQueue, type LeadPort } from './ProjectWakeQueue.js';
import type { PullRequestPort } from './pullRequests.js';
import type { RescueToolPort } from './rescueTools.js';
import { classifyModelCost, rankHarnesses, routeTask } from './routing.js';
import { switchedEffort, type ProjectSessions } from './sessions.js';
import {
  createThreadWorkspace,
  removeThreadWorkspace,
  updateIntegrationCheckout,
  type ThreadWorkspace,
} from './threadWorkspace.js';
import type {
  FailureChoice,
  ProjectRescue,
  ProjectWaiting,
  ProjectWorker,
  QueuedWorkerLaunch,
  WorkerFailure,
} from './types.js';
import type { WorkerToolPort } from './workerTools.js';
import { harnessNames as names } from '../providers/harnessNames.js';

const runsRescue = (harness: ProviderKind) => harnessDefinition(harness).projects?.rescue === true;

type Manager = Pick<
  SessionManager,
  | 'handle'
  | 'retireSession'
  | 'interruptProjectTurn'
  | 'chatGeneration'
  | 'answerQuestion'
  | 'whenSessionsKnown'
  | 'turnsContinuedAtStart'
  | 'harnessLimits'
  | 'altCatalog'
  | 'projectInteractions'
  | 'appendStoredStatus'
  | 'setChatModel'
> & {
  readonly chatLaunches: ProjectSessions;
};

const RESUME_RETRY_MS = 60_000;

type Worker = NonNullable<ReturnType<LeadToolPort['worker']>>;
type Pending = Worker['pending'][number];
type StartInput = Parameters<LeadToolPort['startWorker']>[0];
type Bind = Parameters<LeadToolPort['startWorker']>[1];
type FoundWorker = NonNullable<ReturnType<ProjectRuntime['findWorker']>>;
type Answer = Parameters<LeadToolPort['answerWorker']>[2];

/** What one lead turn was woken with, and what it posted. */
interface Wake {
  messages: readonly { id: string; text: string }[];
  posted: number;
}

interface WorkerTurn {
  generation: object;
  assignmentId: string;
  ended: boolean;
  pendingActions: number;
  reportedOrInterrupted: boolean;
  lastText: string;
  messageId?: string;
}

const SNIPPET_LIMIT = 300;

/**
 * Runs every Project's chats: it starts and wakes the lead, gives each Project
 * chat its tools, and starts and steers workers for the lead.
 */
export class ProjectRuntime implements LeadPort, ProjectSessionTools {
  private readonly queue: ProjectWakeQueue;
  private readonly defaultBranches = new Map<string, string | undefined>();
  /** The workers' chats the last run left working, each until it takes a turn. */
  private readonly leftWorking = new Set<string>();
  private readonly startingWorkers = new Set<string>();
  private readonly doneAutoFixes = new Map<
    string,
    { appSessionId: string; session?: ProjectSessionRef }
  >();
  private readonly portUsers = new Map<string, number>();
  /** Finished workers whose chat failed to close; promotion stops waiting for their ranges. */
  private readonly unclosedWorkers = new Set<string>();
  private readonly promoting = new Map<string, { again: boolean }>();
  private unsubscribeProjects?: () => void;
  private closed = false;
  private readonly wakes = new Map<string, Wake>();
  private readonly questions = new Map<string, Map<string, SessionQuestion>>();
  private readonly answered = new Map<string, { by: 'user' | 'lead'; at: number }>();
  /** Each Project's lead chat as last seen, so a replaced one can be stopped. */
  private readonly leads = new Map<string, { lead: ProjectLead; generation: number }>();
  private readonly unsubscribeLeads: () => void;
  /** Each chat's last error in its own turn, read once that turn has failed. */
  private readonly turnErrors = new Map<
    string,
    Pick<TranscriptEvent, 'text' | 'errorKind' | 'resetsAt'>
  >();
  /** Chats whose failure is being handled, so a second failure meanwhile is not handled twice. */
  private readonly failing = new Set<string>();
  /** Workers restarted after a crash, which pause on the next one until the user moves them. */
  private readonly retried = new Set<string>();
  /** Failure items whose tap is being carried out. */
  private readonly tapping = new Set<string>();
  /** Projects whose next lead chat replaces a failed one and opens with its files. */
  private readonly restartedLeads = new Set<string>();
  /** Retain an idle turn until its tools and any resulting lead wake settle. */
  private readonly workerTurns = new Map<string, WorkerTurn>();

  constructor(
    private readonly projects: ProjectService,
    private readonly manager: Manager,
    private readonly pullRequests: PullRequestPort,
    private readonly failed: (projectId: string, message: string) => void,
    private readonly portRanges = new PortRanges(),
    private readonly library?: LibraryService,
    private readonly prWatch?: PrWatchPort & Pick<PrWatchService, 'watching'>,
  ) {
    this.queue = new ProjectWakeQueue(
      projects,
      this,
      pullRequests,
      failed,
      (url) => this.prWatch?.watching(url) ?? false,
    );
    manager.projectInteractions.consumeProjectGrant = this.consumeGrant;
    manager.projectInteractions.projectGate = this.projectGate;
    manager.projectInteractions.onPermissionAnswered = this.permissionAnswered;
    this.sessions.onWorkerStop = this.stopWorkerGates;
    for (const { id, lead } of projects.list()) this.leads.set(id, { lead, generation: 0 });
    this.unsubscribeLeads = projects.onChange((id) => {
      this.stopReplacedLead(id);
    });
  }

  private get sessions(): ProjectSessions {
    return this.manager.chatLaunches;
  }

  /** Before any wake runs: finds the workers' worktrees and settles starts an earlier run left open. */
  async start(): Promise<void> {
    // Until history has loaded, a chat that ran looks like one that never existed.
    await this.manager.whenSessionsKnown();
    await this.projects.reconcileStarts((task) => this.startEvidence(task));
    for (const { id } of this.projects.list()) {
      for (const task of workersOf(this.projects.find(id)?.tasks ?? []))
        await this.pauseStaleWorker(id, task);
      await this.restorePorts(id);
      // A rescue does not outlive the app; the task waits for the user instead.
      for (const task of this.projects.find(id)?.tasks ?? [])
        if (task.rescue && !this.sessions.isLive(task.rescue.appSessionId))
          await this.rescueEnded(id, task.id, task.rescue.appSessionId);
      this.noteLeftWorking(id);
    }
    this.unsubscribeProjects = this.projects.onChange((projectId) => {
      this.releaseUnusedPorts(projectId);
      this.promoteQueuedWorkers(projectId);
    });
    this.queue.start();
    for (const { id } of this.projects.list()) this.promoteQueuedWorkers(id);
  }

  /**
   * Tells the lead about each worker the last run left working that has had no
   * turn since. Boot adoption asks this runtime what may continue, so it runs
   * once start() has settled.
   */
  async reportStoppedWorkers(): Promise<void> {
    const continued = await this.manager.turnsContinuedAtStart();
    await Promise.all(
      [...this.leftWorking].map(async (appSessionId) => {
        // One that could not start its turn settles too.
        await continued.get(appSessionId);
        const found = this.findWorker(appSessionId);
        const isStopped = () => !this.closed && this.leftWorking.has(appSessionId);
        if (found && isStopped())
          await this.tellLeadOfSilence(
            found,
            'has had no turn running since DROIDEX restarted.',
            isStopped,
          );
      }),
    );
  }

  private noteLeftWorking(projectId: string): void {
    const record = this.projects.find(projectId);
    if (!record || record.archivedAt !== undefined) return;
    for (const { appSessionId, state, pendingStart } of workersOf(record.tasks)) {
      if (!appSessionId || state !== 'working' || pendingStart) continue;
      // Its limit reset continues it.
      if (record.wakes.some((wake) => wake.kind === 'time' && wake.resumes === appSessionId))
        continue;
      if (!this.sessions.get(appSessionId)?.streaming) this.leftWorking.add(appSessionId);
    }
  }

  close(): void {
    this.closed = true;
    this.workerTurns.clear();
    if (this.manager.projectInteractions.consumeProjectGrant === this.consumeGrant)
      delete this.manager.projectInteractions.consumeProjectGrant;
    if (this.manager.projectInteractions.projectGate === this.projectGate)
      delete this.manager.projectInteractions.projectGate;
    if (this.manager.projectInteractions.onPermissionAnswered === this.permissionAnswered)
      delete this.manager.projectInteractions.onPermissionAnswered;
    if (this.sessions.onWorkerStop === this.stopWorkerGates) delete this.sessions.onWorkerStop;
    this.unsubscribeProjects?.();
    this.unsubscribeLeads();
    this.queue.close();
    for (const key of this.portRanges.keys()) this.releaseUnusedRange(key, false);
  }

  /**
   * Another model on the lead's harness carries on in the lead's chat, at an
   * effort that model offers, from the lead's next turn when its harness
   * changes model between turns (SessionModelSettings.update). Another harness
   * leads from a new chat, which takes over at once (ProjectService.setLead).
   */
  async setLead(projectId: string, lead: NewProject['lead']): Promise<ProjectView> {
    const { provider, modelId } = lead;
    const chat = this.projects.find(projectId)?.lead.appSessionId;
    const session = chat ? this.sessions.get(chat) : undefined;
    if (!chat || !modelId || session?.provider !== provider) {
      const view = await this.projects.setLead(projectId, lead);
      // A lead that could not start stalls its wakes; the new one gets its own try.
      this.queue.kick(projectId);
      return view;
    }
    const model = await this.sessions.modelRow({ provider, modelId });
    if (this.projects.find(projectId)?.lead.appSessionId !== chat)
      throw new Error("This Project's lead changed meanwhile. Pick the model again.");
    const reasoningEffort = switchedEffort(model, session.reasoningEffort);
    // The exact version, so a later release never moves the lead.
    const exactId = model?.id ?? modelId;
    const settings = {
      modelId: exactId,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    };
    if (!(await this.manager.setChatModel(chat, settings)))
      throw new Error("The lead's chat restarted or closed before its model changed. Try again.");
    const view = await this.projects.setLeadModel(projectId, chat, exactId);
    // A wake refused while the model changed waits for this.
    this.queue.kick(projectId);
    return view;
  }

  /** An archived Project's agents stop. Their chats stay. */
  async archive(projectId: string, archived: boolean): Promise<ProjectView> {
    const view = await this.projects.archive(projectId, archived);
    if (archived) this.stopAgents(projectId);
    return view;
  }

  /** Archived first, so its agents stop and no other can join it meanwhile. Their chats stay. */
  async delete(projectId: string): Promise<void> {
    await this.archive(projectId, true);
    await this.projects.delete(projectId);
  }

  private stopAgents(projectId: string): void {
    const record = this.projects.find(projectId);
    if (!record) return;
    const chats = [
      record.lead,
      ...record.tasks.flatMap(({ workers, rescue }) => (rescue ? [...workers, rescue] : workers)),
    ];
    for (const { appSessionId } of chats)
      if (appSessionId && this.sessions.isLive(appSessionId))
        this.stopAgent(projectId, appSessionId);
  }

  private stopAgent(projectId: string, appSessionId: string): void {
    this.manager.handle({ type: 'session.interrupt', appSessionId }).catch((error: unknown) => {
      this.failed(projectId, `Could not stop the chat ${appSessionId}: ${errorMessage(error)}`);
    });
  }

  /**
   * A replaced lead's tools stop working, so its turn ends too, and with it
   * any request it waits on that the Project view no longer shows.
   */
  private stopReplacedLead(projectId: string): void {
    const previous = this.leads.get(projectId)?.lead;
    const record = this.projects.find(projectId);
    if (!record) {
      this.leads.delete(projectId);
      return;
    }
    const { lead } = record;
    // Binding the chat opened by this wake keeps the same selection, and a
    // chat that moved to another model stays the lead.
    const sameChat =
      previous?.appSessionId !== undefined && previous.appSessionId === lead.appSessionId;
    const replaced =
      !sameChat &&
      (previous?.provider !== lead.provider ||
        previous.modelId !== lead.modelId ||
        (previous.appSessionId !== undefined && lead.appSessionId === undefined));
    this.leads.set(projectId, {
      lead,
      generation: this.leadGeneration(projectId) + (replaced ? 1 : 0),
    });
    if (!previous?.appSessionId || previous.appSessionId === lead.appSessionId) return;
    // The interrupt drops what the user typed and the old lead has not taken, so the new lead gets it.
    for (const text of this.sessions.pendingSteers(previous.appSessionId))
      this.projects.queueWake(projectId, { kind: 'message', text }).catch((error: unknown) => {
        this.failed(
          projectId,
          `A message still waiting for the previous lead could not reach the new one: ${errorMessage(error)}`,
        );
      });
    this.stopAgent(projectId, previous.appSessionId);
  }

  private releaseUnusedRange(key: string, assigned: boolean): void {
    if (
      !assigned &&
      !this.startingWorkers.has(key) &&
      !this.doneAutoFixes.has(key) &&
      !this.portUsers.has(key)
    )
      this.portRanges.release(key);
  }

  private releaseUnusedPorts(projectId: string): void {
    const tasks = this.closed ? [] : (this.projects.find(projectId)?.tasks ?? []);
    for (const key of this.portRanges.keys()) {
      if (!key.startsWith(`${projectId}/`)) continue;
      const task = workersOf(tasks).find(({ id }) => key === workspaceKey(projectId, id));
      this.releaseUnusedRange(key, task !== undefined && holdsPorts(task));
    }
  }

  private closingWorkerPorts(projectId: string): boolean {
    // Promotion can reuse a finished worker's range as soon as its provider and processes close.
    return workersOf(this.projects.find(projectId)?.tasks ?? []).some(
      ({ id, state }) =>
        (state === 'done' || state === 'stopped') &&
        !this.doneAutoFixes.has(workspaceKey(projectId, id)) &&
        this.portUsers.has(workspaceKey(projectId, id)) &&
        !this.unclosedWorkers.has(workspaceKey(projectId, id)),
    );
  }

  /** Session events that free a lead for its next wake or change what a worker is asking. */
  observe(event: ServerEvent): void {
    if (this.closed) return;
    switch (event.type) {
      case 'session.closed':
        this.turnErrors.delete(event.appSessionId);
        this.workerTurns.delete(event.appSessionId);
        this.questions.delete(event.appSessionId);
        this.retireWorkerPrompts(event.appSessionId);
        this.closedRescue(event.appSessionId);
        this.capacityChanged();
        return;
      case 'error': {
        // The turn's own failure: an earlier error row its harness retried past must not stand for it.
        const { appSessionId, message } = event;
        if (appSessionId && this.turnErrors.get(appSessionId)?.text !== message)
          this.turnErrors.set(appSessionId, { text: message });
        return;
      }
      case 'event.appended': {
        const row = event.event;
        if (row.role !== 'primary' || row.sourceSessionId !== row.appSessionId) return;
        // A child's error, or one its harness retries past, ends nothing.
        if (row.kind === 'error') this.turnErrors.set(row.appSessionId, row);
        else this.workerSaid(row);
        return;
      }
      case 'session.updated': {
        const { appSessionId, streaming, phase } = event.session;
        if (streaming) {
          this.workerTurnStarted(appSessionId);
          return;
        }
        this.workerTurnEnded(appSessionId, phase);
        const error = phase === 'failed' ? this.turnErrors.get(appSessionId) : undefined;
        if (error) {
          this.turnErrors.delete(appSessionId);
          this.sessionFailed(appSessionId, error);
        }
        // A rescue's run is one turn: ended without its report, it closes and the task waits for the user.
        if (phase !== 'intake' && this.rescueOf(appSessionId))
          this.closeSession(appSessionId).catch((error: unknown) => {
            console.warn('Could not close a rescue that stopped:', error);
          });
        const projectId = this.ledBy(appSessionId);
        if (!projectId) return;
        // A turn sets 'running'; ended still running, it answered.
        if (phase === 'running')
          this.projects.leadAnswered(projectId, appSessionId).catch((error: unknown) => {
            this.failed(projectId, `Could not release the lead: ${errorMessage(error)}`);
          });
        this.queue.kick(projectId);
        return;
      }
      case 'question.requested': {
        const { question } = event;
        if (!this.findWorker(question.appSessionId)) return;
        const asked =
          this.questions.get(question.appSessionId) ?? new Map<string, SessionQuestion>();
        asked.set(question.requestId, question);
        this.questions.set(question.appSessionId, asked);
        if (question.questions.length) {
          this.wakeForWorkerPrompt(
            question.appSessionId,
            question.requestId,
            `is asking a question (${question.requestId}): ${questionSummary(question)}\nCheck list_agents and reply with answer_agent.`,
          );
        }
        return;
      }
      case 'approval.requested': {
        this.routePermission(event.request.appSessionId, event.request.requestId);
        return;
      }
      case 'question.answered':
      case 'interaction.cancelled':
        this.settleWorkerPrompt(
          event.appSessionId,
          event.requestId,
          event.type === 'question.answered' || event.answeredByUser === true,
        );
        return;
      default:
        return;
    }
  }

  private workerTurnStarted(appSessionId: string): void {
    this.leftWorking.delete(appSessionId);
    const generation = this.manager.chatGeneration(appSessionId);
    if (!generation) return;
    const previous = this.workerTurns.get(appSessionId);
    if (previous?.generation === generation && !previous.ended) return;
    const worker = this.findWorker(appSessionId)?.worker;
    if (worker?.assignmentId && (worker.resumeState ?? worker.state) === 'working')
      this.workerTurns.set(appSessionId, {
        generation,
        assignmentId: worker.assignmentId,
        ended: false,
        pendingActions: 0,
        reportedOrInterrupted: false,
        lastText: '',
      });
  }

  private workerSaid(row: TranscriptEvent): void {
    const turn = this.workerTurns.get(row.appSessionId);
    if (!turn || turn.ended || row.author === 'user') return;
    if (row.kind === 'tool_call') {
      delete turn.messageId;
      return;
    }
    if (row.kind !== 'text') return;
    // Droid deltas can lack an id. Only join them within one uninterrupted message.
    const messageId = row.textUpdate?.messageId ?? '';
    const continues = turn.messageId === messageId && row.textUpdate?.kind !== 'snapshot';
    turn.lastText = ((continues ? turn.lastText : '') + (row.text ?? '')).slice(-4 * SNIPPET_LIMIT);
    turn.messageId = messageId;
  }

  private hasPendingPrompt(appSessionId: string): boolean {
    return (
      !!this.questions.get(appSessionId)?.size ||
      this.manager.projectInteractions.pendingApprovals(appSessionId).length > 0
    );
  }

  private workerTurnEnded(appSessionId: string, phase: string): void {
    const turn = this.workerTurns.get(appSessionId);
    if (!turn) return;
    if (phase !== 'running' || this.hasPendingPrompt(appSessionId)) {
      this.workerTurns.delete(appSessionId);
      return;
    }
    if (turn.ended) return;
    turn.ended = true;
    this.finishWorkerTurn(appSessionId, turn);
  }

  private beginTurnAction(appSessionId: string, turn: WorkerTurn) {
    // The worker can go idle while a report is saving or a Stop is awaiting a receipt.
    turn.pendingActions++;
    return (succeeded: boolean) => {
      if (this.workerTurns.get(appSessionId) !== turn) return;
      turn.reportedOrInterrupted ||= succeeded;
      turn.pendingActions--;
      if (turn.ended) this.finishWorkerTurn(appSessionId, turn);
    };
  }

  private finishWorkerTurn(appSessionId: string, turn: WorkerTurn): void {
    if (turn.pendingActions || this.workerTurns.get(appSessionId) !== turn) return;
    const found = this.findWorker(appSessionId);
    if (
      turn.reportedOrInterrupted ||
      this.manager.chatGeneration(appSessionId) !== turn.generation ||
      found?.worker.assignmentId !== turn.assignmentId ||
      found.worker.state !== 'working' ||
      found.worker.pendingQuestion
    ) {
      this.workerTurns.delete(appSessionId);
      return;
    }
    const chars = Array.from(turn.lastText.replace(/\s+/g, ' ').trim());
    const snippet =
      chars.length > SNIPPET_LIMIT ? `…${chars.slice(1 - SNIPPET_LIMIT).join('')}` : chars.join('');
    void this.tellLeadOfSilence(
      found,
      `ended its turn without calling report.${snippet ? ` Its last message: ${snippet}` : ''}`,
      () =>
        this.workerTurns.get(appSessionId) === turn &&
        !turn.reportedOrInterrupted &&
        this.manager.chatGeneration(appSessionId) === turn.generation &&
        !this.hasPendingPrompt(appSessionId),
    ).finally(() => {
      if (this.workerTurns.get(appSessionId) === turn) this.workerTurns.delete(appSessionId);
    });
  }

  private async tellLeadOfSilence(
    { projectId, taskId, worker }: FoundWorker,
    what: string,
    isCurrent: () => boolean,
  ): Promise<void> {
    const text = [
      `${taskId} (${worker.id}, ${worker.label}, ${names[worker.harness]}) ${what}`,
      'Check read_handoff or list_agents, or follow up with message_agent.',
    ].join('\n');
    const stale = new Error('The worker is no longer idle.');
    try {
      await this.projects.wakeForSilentWorker(projectId, taskId, worker, text, () => {
        if (!isCurrent()) throw stale;
      });
    } catch (error) {
      if (error !== stale)
        this.failed(
          projectId,
          `Could not tell the lead ${worker.id} went quiet: ${errorMessage(error)}`,
        );
    }
  }

  private findWorker(appSessionId: string) {
    for (const { id: projectId } of this.projects.list()) {
      const record = this.projects.find(projectId);
      if (!record || record.archivedAt !== undefined) continue;
      for (const task of record.tasks) {
        const worker = task.workers.find((w) => w.appSessionId === appSessionId);
        if (!worker) continue;
        const worktree = worker.worktree ?? this.sessions.get(appSessionId)?.cwd ?? record.cwd;
        return {
          projectId,
          taskId: task.id,
          taskTitle: task.title,
          worker,
          cwd: record.cwd,
          worktree,
          branch: worker.branch,
        };
      }
    }
    return undefined;
  }

  private currentAssignment(
    appSessionId: string,
    assignmentId: string,
    nativePrompt = false,
  ): boolean {
    const task = this.findWorker(appSessionId)?.worker;
    return (
      !this.closed &&
      task?.assignmentId === assignmentId &&
      (holdsPorts(task) || (nativePrompt && task.state === 'done'))
    );
  }

  private readonly stopWorkerGates = async (appSessionId: string) => {
    this.markWorkerInterrupted(appSessionId);
    if (this.projects.projectForSession(appSessionId))
      await this.projects.clearWorkerGates(appSessionId, 'stop');
  };

  private markWorkerInterrupted(appSessionId: string): void {
    // Stop can publish more streaming summaries before the provider settles this turn.
    const turn = this.workerTurns.get(appSessionId);
    if (turn) turn.reportedOrInterrupted = true;
  }

  private readonly consumeGrant = (appSessionId: string, approval: ProviderApprovalRequest) => {
    const worker = this.findWorker(appSessionId);
    if (!worker?.worker.commandGrants) return;
    const provider = this.sessions.get(appSessionId)?.provider;
    if (!provider) return;
    const command = singleShellCommand(approval, { worktree: worker.worktree, provider });
    const grant = worker.worker.commandGrants.find(
      (entry) =>
        command === withoutOwnFolder(entry.command, worker.worktree) &&
        entry.expiresAt > Date.now() &&
        resolve(worker.worktree) === resolve(entry.worktree),
    );
    if (!grant) return;
    return this.projects
      .consumeCommandGrant(worker.projectId, worker.worker.id, grant)
      .then((spent) => spent && this.currentAssignment(appSessionId, grant.assignmentId));
  };

  // The same reading that routes a request to a gate.
  private readonly projectGate = (appSessionId: string, approval: ProviderApprovalRequest) => {
    const worker = this.findWorker(appSessionId);
    return worker && this.gateOf(worker, approval);
  };

  private gateOf(worker: FoundWorker, approval: ProviderApprovalRequest) {
    return classifyApproval(approval, this.gateContext(worker));
  }

  private gateContext({ worktree, branch, cwd }: FoundWorker) {
    return {
      worktree,
      currentBranch: branch,
      branchForDir: checkedOutBranch,
      defaultBranch: this.defaultBranches.get(cwd),
    };
  }

  private readonly permissionAnswered = (
    request: PermissionRequest,
    outcome: PermissionOutcome,
  ) => {
    const worker = this.findWorker(request.appSessionId);
    if (!worker || outcome === 'cancel') return;
    // A gate answered in the worker's own chat reads as the gate it settles.
    const gate = this.projects
      .find(worker.projectId)
      ?.waiting.find(
        (item) =>
          item.kind === 'gate' &&
          'requestId' in item.step &&
          item.step.requestId === request.requestId,
      );
    const allow = gate ? 'Approve' : 'Allow once';
    const answer = isApprovalOutcome(outcome) ? allow : 'Deny';
    this.recordAnswer(worker.projectId, recordedPermissionPrompt(request, gate?.text), answer);
  };

  /**
   * Keeps the user's answer to a Project prompt in the lead's chat, where the
   * Project's conversation shows it. A lead that has not started yet has no
   * chat, so the answer goes into the chat of the lead it replaces.
   */
  recordAnswer(projectId: string, prompt: string, answer: string): void {
    const record = this.projects.find(projectId);
    const lead = record?.lead.appSessionId ?? record?.earlierLeads?.at(-1)?.appSessionId;
    if (!lead) return;
    // The Project chat reads this back (givenAnswers.ts); the two must stay in step.
    this.manager
      .appendStoredStatus(lead, `Asked: ${prompt}\nAnswered: ${answer}`)
      .catch((error: unknown) => {
        this.failed(
          projectId,
          `Could not keep your answer in the lead's chat: ${errorMessage(error)}`,
        );
      });
  }

  private permissions(appSessionId: string) {
    const worker = this.findWorker(appSessionId);
    if (!worker || (!holdsPorts(worker.worker) && worker.worker.state !== 'done')) return [];
    const approvals = this.manager.projectInteractions.pendingApprovals(appSessionId);
    return approvals.map((approval) => {
      const { requestId, title, detail } = approval.request;
      const gate = this.gateOf(worker, approval);
      return {
        kind: 'permission' as const,
        requestId,
        summary: detail.trim() ? `${title}: ${detail.trim()}` : title,
        // A gate held this step when it asked. The worktree may be on another branch by now.
        gate: gate === 'none' ? ('unreadable' as const) : gate,
      };
    });
  }

  private routePermission(appSessionId: string, requested?: string): void {
    // A worker has one strip item. When it closes, surface the next live gate, not another lead wake.
    const permission = this.permissions(appSessionId).find(
      (item) => requested === undefined || item.requestId === requested,
    );
    if (!permission) return;
    const { gate, summary, requestId } = permission;
    const worker = this.findWorker(appSessionId);
    if (!worker) return;
    const { projectId, taskId } = worker;
    void this.openPromptGate(projectId, taskId, worker.worker, requestId, gate, summary);
  }

  private async openPromptGate(
    projectId: string,
    taskId: string,
    task: ProjectWorker,
    requestId: string,
    gate: Exclude<ApprovalGate, 'none'>,
    summary: string,
  ): Promise<void> {
    const { appSessionId: appSessionId, assignmentId } = task;
    if (!appSessionId || !assignmentId) return;
    const interactions = this.manager.projectInteractions;
    const approval = interactions
      .pendingApprovals(appSessionId)
      .find(({ request }) => request.requestId === requestId);
    if (!approval) return;
    const pending = () =>
      this.currentAssignment(appSessionId, assignmentId, true) &&
      interactions.pendingApprovals(appSessionId).includes(approval);
    const merge = gate !== 'unreadable' && gate.kind === 'merge-to-main';
    const otherBranch = merge ? this.mergesIntoOtherBranch(approval) : undefined;
    if (otherBranch && (await otherBranch)) {
      if (pending()) await interactions.respondToApproval(appSessionId, requestId, 'proceed_once');
      return;
    }
    for (let attempt = 0; pending(); attempt++) {
      try {
        await this.projects.openPromptGate(
          projectId,
          taskId,
          task,
          approval.request,
          gate,
          summary,
        );
        return;
      } catch (error) {
        if (!pending()) return;
        if (attempt === 2) {
          await interactions.respondToApproval(appSessionId, requestId, 'cancel');
          this.failed(projectId, `Could not open ${task.id}'s gate: ${String(error)}`);
          return;
        }
        await delay(25 * (attempt + 1));
      }
    }
  }

  /**
   * Whether a `gh pr merge`, alone or before steps no gate holds, targets a
   * branch other than `main`, `master` or the repository's default, such as the
   * Project's integration branch, so it needs no user. Undefined when there is
   * nothing to look up, so every other gate opens at once.
   */
  private mergesIntoOtherBranch(approval: ProviderApprovalRequest): Promise<boolean> | undefined {
    const { appSessionId } = approval.request;
    const worker = this.findWorker(appSessionId);
    const provider = this.sessions.get(appSessionId)?.provider;
    if (!worker || !provider) return;
    const command = singleShellCommand(approval, { worktree: worker.worktree, provider });
    const context = this.gateContext(worker);
    const target = command && pullRequestMergeTarget(command, context);
    if (!target || !context.defaultBranch) return;
    return this.pullRequests.view(target, worker.worktree).then(
      (pr) => {
        const base = pr.status === 'ok' && 'baseRefName' in pr ? pr.baseRefName : undefined;
        return !!base && !defaultBranches(context).includes(base);
      },
      // A failed lookup leaves the merge with the user.
      () => false,
    );
  }

  private wakeForWorkerPrompt(appSessionId: string, requestId: string, text: string): void {
    const worker = this.findWorker(appSessionId);
    if (!worker) return;
    const state = worker.worker.resumeState ?? worker.worker.state;
    if (state !== 'working' && state !== 'done') return;
    const { projectId, taskId } = worker;
    void this.projects
      .notifyWorkerPrompt(projectId, taskId, appSessionId, {
        requestId,
        text: `${taskId} (${worker.worker.id}) ${text}`,
        at: Date.now(),
      })
      .catch((error: unknown) => {
        console.error(
          `Could not wake the Project lead for ${taskId}'s request ${requestId}:`,
          error,
        );
      });
  }

  private settleWorkerPrompt(appSessionId: string, requestId: string, answered: boolean): void {
    const asked = this.questions.get(appSessionId);
    const wasQuestion = asked?.delete(requestId);
    if (asked?.size === 0) this.questions.delete(appSessionId);
    const worker = this.findWorker(appSessionId);
    if (answered && (worker || wasQuestion) && !this.answered.has(`${appSessionId}/${requestId}`))
      this.noteAnswer(appSessionId, requestId, 'user');
    this.retireWorkerPrompts(appSessionId, requestId);
    if (worker && !wasQuestion) this.routePermission(appSessionId);
  }

  private retireWorkerPrompts(appSessionId: string, requestId?: string): void {
    void Promise.all([
      this.projects.clearWorkerPromptWake(appSessionId, requestId),
      this.projects.clearWorkerGates(appSessionId, { requestId }),
    ]).catch((error: unknown) => {
      console.error(`Could not clear Project requests for ${appSessionId}:`, error);
    });
  }

  private async retainWorkerPorts(
    { projectId, taskId, workerId }: Extract<ProjectRole, { role: 'worker' }>,
    session: ProjectSessionRef,
  ): Promise<WorkerPortUse | undefined> {
    const activeProject = () => {
      const record = this.projects.find(projectId);
      return this.closed || record?.archivedAt !== undefined ? undefined : record;
    };
    const record = activeProject();
    if (!record) throw new Error('This Project is no longer active.');
    const key = workspaceKey(projectId, workerId);
    const fix = this.doneAutoFixes.get(key);
    if (fix?.appSessionId === session.id && this.portRanges.get(key)) {
      if (fix.session) throw new Error('This Auto-fix already has a worker session.');
      fix.session = session;
    } else if (!session.clientRef) {
      const task = record.tasks
        .find((entry) => entry.id === taskId)
        ?.workers.find((w) => w.id === workerId);
      if (task?.appSessionId !== session.id)
        throw new Error('This Project worker is no longer active.');
      // Finished chats can open for history. Only a leased Auto-fix can take a turn.
      if (task.state === 'done' || task.state === 'stopped') return undefined;
      if ((task.resumeState ?? task.state) !== 'working')
        throw new Error('This Project worker is no longer active.');
      const saved = parsePortRange(task.ports);
      if (!saved) return undefined;
      if (!(await this.portRanges.reserve(key, saved)))
        throw new Error(`${taskId}'s saved port range is still leased by another worker.`);
      const current = activeProject()
        ?.tasks.find((entry) => entry.id === taskId)
        ?.workers.find((w) => w.id === workerId);
      if (
        current?.appSessionId !== session.id ||
        current.assignmentId !== task.assignmentId ||
        (current.resumeState ?? current.state) !== 'working'
      ) {
        this.releaseUnusedPorts(projectId);
        throw new Error('This Project worker is no longer active.');
      }
    }
    const range = this.portRanges.get(key);
    if (!range) throw new Error(`${taskId} has no reserved port range.`);
    this.portUsers.set(key, (this.portUsers.get(key) ?? 0) + 1);
    let released = false;
    return {
      extraEnv: portRangeEnv(range),
      release: () => {
        if (released) return;
        released = true;
        const count = this.portUsers.get(key);
        if (count && count > 1) this.portUsers.set(key, count - 1);
        else {
          this.portUsers.delete(key);
          this.unclosedWorkers.delete(key);
        }
        this.releaseUnusedPorts(projectId);
        this.promoteQueuedWorkers(projectId);
      },
    };
  }

  capacityChanged(): void {
    if (this.closed) return;
    for (const { id } of this.projects.list()) {
      this.queue.kick(id);
      this.promoteQueuedWorkers(id);
    }
  }

  private promoteQueuedWorkers(projectId: string): void {
    if (this.closed || this.closingWorkerPorts(projectId)) return;
    const running = this.promoting.get(projectId);
    if (running) {
      running.again = true;
      return;
    }
    if (!this.projects.readyQueuedWorkers(projectId).length) return;
    const promotion = { again: false };
    let failed = false;
    this.promoting.set(projectId, promotion);
    void this.drainQueuedWorkers(projectId, promotion)
      .catch((error: unknown) => {
        failed = true;
        this.failed(projectId, `Could not start a queued worker: ${String(error)}`);
      })
      .finally(() => {
        this.promoting.delete(projectId);
        if (promotion.again && !failed) this.promoteQueuedWorkers(projectId);
      });
  }

  private async drainQueuedWorkers(
    projectId: string,
    promotion: { again: boolean },
  ): Promise<void> {
    const skipped = new Set<string>();
    let retryRefused = true;
    while (!this.closed && !this.closingWorkerPorts(projectId)) {
      // This check consumes earlier notifications, including a failed launch freeing its own slot.
      promotion.again = false;
      const [workerId] = this.projects.readyQueuedWorkers(projectId, skipped);
      if (!workerId) return;
      const record = this.projects.leadRecord(projectId);
      const parent = record.tasks.find((t) => t.workers.some((w) => w.id === workerId));
      const task = parent?.workers.find((w) => w.id === workerId);
      if (!parent || !task?.queuedLaunch) return;
      const { id } = parent;
      const assignmentId = task.assignmentId;
      const isCurrent = () => {
        const latest = this.projects.find(projectId);
        return !this.closed && latest !== undefined && latest.archivedAt === undefined;
      };
      const checkCurrent = () => {
        if (!isCurrent()) throw new Error('This Project is no longer active.');
      };
      const { harness, profile, model } = task.queuedLaunch;
      try {
        const [plan, brief, info] = await Promise.all([
          this.projects.readPlan(projectId),
          this.projects.readBrief(projectId, id, workerId),
          this.harness(harness, profile),
        ]);
        if (!isCurrent() || this.closingWorkerPorts(projectId)) return;
        const latest = this.projects
          .find(projectId)
          ?.tasks.find((entry) => entry.id === id)
          ?.workers.find((w) => w.id === workerId);
        if (latest?.state !== 'queued' || latest.assignmentId !== assignmentId) continue;
        const parsedPlan = plan && parsePlan(plan.content);
        const spec = parsedPlan?.ok && parsedPlan.value.tasks.find((entry) => entry.id === id);
        const parsedBrief = brief && parseBrief(brief.content, id);
        if (!plan || !parsedPlan?.ok || !spec || !brief || !parsedBrief?.ok)
          throw new Error(`${id}'s queued brief or plan is missing or invalid.`);

        if (!parent.workers.some((w) => w.started))
          checkTaskOrder(record.tasks, parsedPlan.value, spec);
        checkReview(record.tasks, parsedPlan.value, spec, task);
        workerModel(harness, info, model);
        const launched = await launchWorker(
          this.projects,
          projectId,
          (settings, bind) => this.startWorker(projectId, settings, bind, isCurrent),
          {
            settings: {
              ...task.queuedLaunch,
              taskId: id,
              workerId,
              label: task.label,
              queue: false,
            },
            previous: task,
            skipped,
            planVersion: plan.version,
            baseVersion: brief.version,
            brief: parsedBrief.value,
            checkCurrent,
          },
        );
        if (!launched && !retryRefused) return;
        // A slot may have opened as the chat declined admission. Retry once
        // without a new signal, then wait for capacity rather than spinning.
        retryRefused = Boolean(launched);
      } catch (error) {
        if (!isCurrent()) return;
        skipped.add(workerId);
        this.failed(projectId, `Could not start queued worker ${id}: ${String(error)}`);
      }
    }
  }

  private async pauseStaleWorker(projectId: string, task: ProjectWorker) {
    if (this.closed || !task.appSessionId || (task.resumeState ?? task.state) !== 'working') return;
    const summary = this.sessions.get(task.appSessionId);
    if (summary?.provider === 'codex' && summary.projectTools !== projectToolSet('worker'))
      await this.projects.releaseWorker(projectId, task.id, 'paused', task);
  }

  async serve(session: ProjectSessionRef) {
    const caller =
      (session.clientRef ? this.sessions.launchRole(session.clientRef) : undefined) ??
      roleByMembership(
        this.projects.list().flatMap(({ id }) => this.projects.find(id) ?? []),
        session.id,
      );
    if (!caller) return;
    let server;
    switch (caller.role) {
      case 'lead':
        server = createProjectMcpServer(
          caller,
          this.projects,
          this.leadToolPort(caller.projectId, session),
          this.pullRequests,
        );
        break;
      case 'worker':
        if (!session.clientRef) {
          const worker = this.findWorker(session.id);
          if (worker) await this.pauseStaleWorker(worker.projectId, worker.worker);
        }
        server = createProjectMcpServer(
          caller,
          this.projects,
          this.workerToolPort(caller, session),
        );
        break;
      case 'rescue':
        server = createProjectMcpServer(
          caller,
          this.projects,
          this.rescueToolPort(caller, session),
        );
        break;
    }
    return {
      caller,
      server,
      ...(caller.role === 'worker'
        ? { retainWorkerPorts: () => this.retainWorkerPorts(caller, session) }
        : {}),
    };
  }

  private workerToolPort(
    { projectId, taskId, workerId }: Extract<ProjectRole, { role: 'worker' }>,
    session: ProjectSessionRef,
  ): WorkerToolPort {
    const readAttempt = () => {
      const appSessionId = session.id;
      const task = this.projects
        .find(projectId)
        ?.tasks.find((entry) => entry.id === taskId)
        ?.workers.find((w) => w.id === workerId);
      const harness = this.sessions.get(appSessionId)?.provider;
      if (task?.appSessionId === appSessionId && task.assignmentId && harness)
        return { appSessionId, assignmentId: task.assignmentId, harness };
      return undefined;
    };
    // A new chat gets its assignment before its first turn, after its server is built.
    const opening = !session.id;
    let attempt = opening ? undefined : readAttempt();
    return {
      library: this.library,
      prWatch: this.prWatch,
      hasActiveAutoFix: () => {
        const run = this.doneAutoFixes.get(workspaceKey(projectId, workerId));
        return run?.session === session && run.appSessionId === session.id && session.isCurrent();
      },
      currentAttempt: () => {
        if (!session.isCurrent()) return undefined;
        if (opening) attempt ??= readAttempt();
        if (!attempt) return undefined;
        const live = this.sessions.get(attempt.appSessionId);
        return { ...attempt, ...(live ? { modelId: live.modelId ?? null } : {}) };
      },
      finished: ({ appSessionId, assignmentId }) => {
        // Let the report handler return before closing its own MCP server.
        setImmediate(() => {
          const worker = this.findWorker(appSessionId)?.worker;
          if (this.closed || worker?.assignmentId !== assignmentId) return;
          const close =
            worker.state === 'done'
              ? this.manager.retireSession(appSessionId)
              : this.manager.handle({ type: 'session.close', appSessionId });
          void close.catch((error: unknown) => {
            this.failed(projectId, `Could not close ${workerId}: ${String(error)}`);
            this.unclosedWorkers.add(workspaceKey(projectId, workerId));
            this.promoteQueuedWorkers(projectId);
          });
        });
      },
      beginLeadContact: ({ appSessionId, assignmentId }) => {
        if (!appSessionId) return;
        const turn = this.workerTurns.get(appSessionId);
        if (!turn || turn.ended || turn.assignmentId !== assignmentId) return;
        return this.beginTurnAction(appSessionId, turn);
      },
    };
  }

  /** What the user types to the lead are their words too, as a wake's messages are. */
  heardUser(appSessionId: string, text: string): void {
    const projectId = this.ledBy(appSessionId);
    if (!projectId || this.projects.find(projectId)?.archivedAt !== undefined) return;
    const wake = this.wakes.get(projectId) ?? { messages: [], posted: 0 };
    this.wakes.set(projectId, {
      ...wake,
      messages: [...wake.messages, { id: randomUUID(), text }],
    });
  }

  /** A completed checkout can still receive PR feedback, but never a manual turn. */
  autoFixTarget(appSessionId: string) {
    const project = this.projects.projectForSession(appSessionId);
    const record = project && this.projects.find(project.id);
    if (!record || this.closed || record.archivedAt !== undefined) return;
    if (record.lead.appSessionId === appSessionId)
      return { role: 'lead', projectId: record.id } as const;
    const worker = workersOf(record.tasks).find((w) => w.appSessionId === appSessionId);
    if (!worker || worker.pendingStart !== undefined) return;
    const working = worker.state === 'working' && (worker.resumeState ?? 'working') === 'working';
    const waiting = worker.state === 'waiting on you' && worker.resumeState === 'working';
    const done = worker.state === 'done' && worker.resumeState === undefined;
    if (!working && !waiting && !done) return;
    return {
      role: 'worker',
      projectId: record.id,
      workerId: worker.id,
      assignmentId: worker.assignmentId,
      done,
      waiting,
    } as const;
  }

  async autoFix(
    appSessionId: string,
    prompt: string,
    current: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    const role = this.autoFixTarget(appSessionId);
    if (!role || !current()) return { status: 'cancelled' };
    if (role.role === 'lead') {
      const prior = this.sessions.get(appSessionId);
      if (!prior || (prior.provider === 'codex' && prior.projectTools !== projectToolSet('lead')))
        return { status: 'unavailable', error: 'Open the Project lead to refresh its tools.' };
      return this.queue.autoFix(role.projectId, appSessionId, prompt, current);
    }
    if (role.waiting) return { status: 'busy', retryOn: 'target' };
    const isCurrent = () => {
      const target = this.autoFixTarget(appSessionId);
      return (
        current() &&
        target?.role === 'worker' &&
        !target.waiting &&
        target.projectId === role.projectId &&
        target.assignmentId === role.assignmentId &&
        target.workerId === role.workerId &&
        target.done === role.done
      );
    };
    if (!role.done)
      return this.sessions.deliver(appSessionId, prompt, isCurrent, { autoFix: true });
    return this.runDoneAutoFix(role, appSessionId, prompt, isCurrent);
  }

  private async runDoneAutoFix(
    { projectId, workerId }: { projectId: string; workerId: string },
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    const key = workspaceKey(projectId, workerId);
    const release = await this.projects.reserveAutoFix(projectId, appSessionId, isCurrent);
    if (release === 'cancelled') return { status: 'cancelled' };
    if (release === 'busy') return { status: 'busy', retryOn: 'capacity' };
    const run: { appSessionId: string; session?: ProjectSessionRef } = { appSessionId };
    this.doneAutoFixes.set(key, run);
    const unbound = () => this.sessions.isLive(appSessionId) && !run.session?.isCurrent();
    let historyGeneration: object | undefined;
    // Delivery may join a history resume that already spawned without the lease.
    const canDeliver = () => {
      if (!isCurrent()) return false;
      if (!unbound()) return true;
      historyGeneration ??= this.manager.chatGeneration(appSessionId);
      return false;
    };
    const finish = async () => {
      if (this.doneAutoFixes.get(key) !== run) return;
      try {
        const idleHistory =
          historyGeneration &&
          this.manager.chatGeneration(appSessionId) === historyGeneration &&
          !this.sessions.get(appSessionId)?.streaming;
        if (run.session?.isCurrent() || idleHistory) await this.manager.retireSession(appSessionId);
      } catch (error) {
        this.unclosedWorkers.add(key);
        this.failed(projectId, `Could not close ${workerId}: ${String(error)}`);
      } finally {
        this.doneAutoFixes.delete(key);
        release();
        this.releaseUnusedPorts(projectId);
        this.promoteQueuedWorkers(projectId);
      }
    };
    let accepted = false;
    try {
      if (!isCurrent()) return { status: 'cancelled' };
      if (this.portUsers.has(key) || this.startingWorkers.has(key))
        return { status: 'busy', retryOn: 'capacity' };
      await this.portRanges.allocate(key);
      if (!isCurrent()) return { status: 'cancelled' };
      // An idle history view has no worker environment. Resume it with this turn's lease.
      if (unbound()) {
        if (this.sessions.get(appSessionId)?.streaming)
          return { status: 'busy', retryOn: 'target' };
        await this.manager.retireSession(appSessionId);
        if (!isCurrent()) return { status: 'cancelled' };
      }
      const receipt = await this.sessions.deliver(appSessionId, prompt, canDeliver, {
        autoFix: true,
      });
      if (receipt.status === 'cancelled' && isCurrent() && historyGeneration)
        return { status: 'busy', retryOn: 'target' };
      if (receipt.status !== 'accepted') return receipt;
      accepted = true;
      return { ...receipt, settled: receipt.settled.finally(finish) };
    } finally {
      if (!accepted) await finish();
    }
  }
  private ledBy(appSessionId: string): string | undefined {
    return this.projects
      .list()
      .find(({ id }) => this.projects.find(id)?.lead.appSessionId === appSessionId)?.id;
  }

  /**
   * Whether a turn the last run cut off may carry on. A worker that asked a
   * question, whose start was never settled or whose run ended waits instead,
   * and a rescue does not outlive the app.
   */
  mayContinue(appSessionId: string, projectTools?: ProjectToolSet): Promise<boolean> {
    const worker = this.findWorker(appSessionId)?.worker;
    if (worker)
      return Promise.resolve(
        worker.state === 'working' && !worker.pendingStart && !worker.pendingQuestion,
      );
    const led = this.ledBy(appSessionId);
    return Promise.resolve(led ? this.isActive(led) : !projectToolRole({ projectTools }));
  }

  refusedTurn(appSessionId: string, projectTools: ProjectToolSet): string | undefined {
    const worker = this.findWorker(appSessionId)?.worker;
    if (!worker)
      return projectToolRole({ projectTools }) === 'worker'
        ? 'This Project worker is no longer active.'
        : undefined;
    if (worker.pendingStart !== undefined)
      return `${worker.id} is still starting. Wait for its start check to settle.`;
    if ((worker.resumeState ?? worker.state) === 'working') return undefined;
    if (worker.state === 'paused')
      return `${worker.id} is paused. Use the failure card to resume or move it, or ask the lead to restart it.`;
    if (worker.state === 'queued') return `${worker.id} is queued for a worker slot.`;
    return `${worker.id} has finished. Ask the lead to start a new worker.`;
  }

  /** What a stopped worker ran on, to start it again the same way. */
  private sameLaunch({ harness }: ProjectWorker, appSessionId: string, model: string) {
    const session = this.sessions.get(appSessionId);
    return {
      harness,
      model,
      profile: session?.droidProfile,
      effort: session?.reasoningEffort,
      ultracode: session?.ultracode,
    };
  }

  /** A failure's reset came: the worker it stopped carries on, on the same harness. A held lead was released with the wake. */
  resume(projectId: string, appSessionId: string): void {
    const found = this.findWorker(appSessionId);
    if (found?.projectId !== projectId) return;
    const { taskId, taskTitle, worker } = found;
    const { assignmentId, modelId } = worker;
    const paused = worker.state === 'paused';
    let resumed: Promise<unknown>;
    if (paused && modelId)
      resumed = this.relaunchWorker(
        projectId,
        taskId,
        worker,
        this.sameLaunch(worker, appSessionId, modelId),
      );
    else if (assignmentId && this.currentAssignment(appSessionId, assignmentId))
      resumed = this.messageWorker(
        appSessionId,
        'From DROIDEX, not the user:\n\nThe usage limit has reset. Carry on from where you stopped.',
        () => this.currentAssignment(appSessionId, assignmentId),
      );
    else return;
    const notContinued = (error: unknown) => {
      this.failed(
        projectId,
        `Could not continue ${taskId} after its reset: ${errorMessage(error)}`,
      );
    };
    void resumed
      .catch((error: unknown) => {
        notContinued(error);
        return undefined;
      })
      .then(async (continued) => {
        if (continued) return;
        // The reset is not lost: a paused worker waits for the user's tap, a busy one is tried again shortly.
        if (paused) {
          const current = !(await this.handoffStale(projectId, taskId, worker));
          const summary = `${names[worker.harness]}'s limit reset, but the worker could not continue on it.`;
          await this.offerMove(
            projectId,
            taskId,
            worker,
            { harness: worker.harness, summary },
            current,
          );
        } else {
          const taskName = taskTitle ? `${taskTitle} (${taskId})` : taskId;
          const title = worker.title ?? taskTitle;
          const workerName = title ? `${title} (${worker.id})` : worker.id;
          await this.projects.setWake(
            projectId,
            {
              kind: 'time',
              at: Date.now() + RESUME_RETRY_MS,
              note: `${taskName}: DROIDEX tries again to continue ${workerName} after its reset.`,
              resumes: appSessionId,
            },
            undefined,
            true,
          );
        }
      })
      .catch(notContinued);
  }

  async deliver(
    projectId: string,
    prompt: string,
    isCurrent: () => boolean,
    autoFix = false,
  ): Promise<AutomationDeliveryReceipt> {
    const record = this.projects.leadRecord(projectId);
    const messages = record.inbox.filter((wake) => wake.kind === 'message');
    const receipt = await this.wakeLead(projectId, record.lead, prompt, isCurrent, autoFix);
    // A lead that may have taken the wake may quote its messages. A wake of
    // reports alone keeps the user's last words, typed in its chat or queued.
    if (receipt.status === 'accepted' || receipt.status === 'unknown')
      this.wakes.set(projectId, {
        messages: messages.length
          ? messages.map(({ id, text: words }) => ({ id, text: words }))
          : (this.wakes.get(projectId)?.messages ?? []),
        posted: 0,
      });
    return receipt;
  }

  private leadGeneration(projectId: string) {
    return this.leads.get(projectId)?.generation ?? 0;
  }

  /** Opens the lead with the wake as its first prompt when it has no chat yet. */
  private async wakeLead(
    projectId: string,
    lead: ProjectLead,
    text: string,
    isCurrent: () => boolean,
    autoFix: boolean,
  ): Promise<AutomationDeliveryReceipt> {
    // The wake belongs to the lead chosen now: a lead replaced meanwhile must not take it.
    let owner = lead.appSessionId;
    const generation = this.leadGeneration(projectId);
    const ownsWake = () => {
      const selected = this.projects.find(projectId)?.lead;
      return (
        isCurrent() &&
        this.leadGeneration(projectId) === generation &&
        selected?.provider === lead.provider &&
        selected.appSessionId === owner &&
        // A lead's chat may move to another model; a new chat opens on the one picked.
        (owner !== undefined || selected.modelId === lead.modelId)
      );
    };
    const prior = owner ? this.sessions.get(owner) : undefined;
    if (
      owner &&
      prior &&
      (prior.provider !== 'codex' || prior.projectTools === projectToolSet('lead'))
    )
      return this.sessions.deliver(owner, text, ownsWake, { wakingProjectLead: true, autoFix });
    if (autoFix) return { status: 'cancelled' };
    // A new chat for a lead that ran before carries on from the Project's files.
    const restarting = !owner && this.restartedLeads.has(projectId);
    if ((owner && prior) || restarting || this.projects.find(projectId)?.earlierLeads?.length) {
      const files = await Promise.all(
        ['LEAD.md', 'TEAM.md'].map((path) => this.projects.readFile(projectId, path)),
      );
      const plan = await this.projects.readPlan(projectId);
      if (!ownsWake()) return { status: 'cancelled' };
      text = [
        `LEAD.md\n${files[0].content}`,
        `TEAM.md\n${files[1].content}`,
        plan && `PLAN.md\n${plan.content}`,
        text,
      ]
        .filter(Boolean)
        .join('\n\n');
    }
    const modelId =
      lead.modelId ??
      modelChoice(
        (await this.sessions.catalog()).find((entry) => entry.provider === lead.provider),
        true,
      ).defaultModel;
    if (!ownsWake()) return { status: 'cancelled' };
    const record = this.projects.leadRecord(projectId);
    const opened = await this.sessions
      .open(
        {
          title: record.name,
          provider: lead.provider,
          ...(modelId ? { modelId } : {}),
          autonomy: 'high',
          cwd: record.cwd,
          project: { projectId, role: 'lead' },
        },
        async (session) => {
          await this.projects.bindLead(projectId, session.appSessionId, lead, ownsWake);
          owner = session.appSessionId;
          if (restarting) this.restartedLeads.delete(projectId);
          return text;
        },
        ownsWake,
      )
      .catch((error: unknown) => {
        if (ownsWake()) throw error;
        return undefined;
      });
    if (opened === null)
      return ownsWake() ? { status: 'busy', retryOn: 'capacity' } : { status: 'cancelled' };
    return opened?.receipt ?? { status: 'cancelled' };
  }

  private leadToolPort(projectId: string, session: ProjectSessionRef): LeadToolPort {
    const isCurrent = () => {
      const record = this.projects.find(projectId);
      return (
        !this.closed &&
        record !== undefined &&
        record.archivedAt === undefined &&
        record.lead.appSessionId === session.id &&
        session.isCurrent()
      );
    };
    return {
      isCurrent,
      library: this.library,
      prWatch: this.prWatch,
      userMessages: () => this.wakes.get(projectId)?.messages ?? [],
      limits: (provider) => this.manager.harnessLimits.read(provider),
      availability: () => this.availability(),
      harness: (provider, profile) => this.harness(provider, profile),
      worker: (workerId, appSessionId) => this.worker(projectId, workerId, appSessionId),
      workerChanges: readWorktreeChanges,
      startWorker: (input, bind) => this.startWorker(projectId, input, bind, isCurrent),
      messageWorker: (appSessionId, message) => {
        const assignmentId = this.findWorker(appSessionId)?.worker.assignmentId;
        return this.messageWorker(
          appSessionId,
          message,
          () =>
            assignmentId !== undefined &&
            isCurrent() &&
            this.currentAssignment(appSessionId, assignmentId),
        );
      },
      answeredRequest: (appSessionId, requestId) =>
        this.answered.get(`${appSessionId}/${requestId}`),
      answerWorker: (appSessionId, requestId, answer) => {
        this.answerWorker(appSessionId, requestId, answer, isCurrent);
      },
      interruptWorker: (appSessionId, mode) => this.interruptWorker(appSessionId, mode, isCurrent),
      hasTranscript: (appSessionId) => this.hasTranscript(appSessionId),
      rescue: (taskId, worker) => this.startRescue(projectId, taskId, worker, undefined, isCurrent),
      updatesThisWake: () => this.wakes.get(projectId)?.posted ?? 0,
      // The lead's chat shows the update as the tool call that posted it.
      postUpdate: () => {
        const wake = this.wakes.get(projectId);
        if (wake) wake.posted += 1;
        return Date.now();
      },
    };
  }

  private async availability(cheapest = false) {
    const catalog = await this.sessions.catalog();
    function availabilityFor(provider: ProviderKind) {
      const status = catalog.find((entry) => entry.provider === provider);
      return {
        readiness: status?.readiness,
        ...modelChoice(status, cheapest),
      };
    }
    const profileModels = new Map<DroidProfile, ReturnType<typeof modelChoice>>();
    const renewableLogins = new Set<'main' | DroidProfile>();
    if (hasDroidLogin(droidHome())) renewableLogins.add('main');
    const droid = catalog.find((entry) => entry.provider === 'droid');
    for (const profile of enabledDroidProfiles()) {
      try {
        const alt = this.manager.altCatalog(profile);
        if (alt.renewableLogin) renewableLogins.add(profile);
        if (droid) profileModels.set(profile, modelChoice(altSelection(alt, droid), cheapest));
      } catch {
        // An invalid or shared profile home must not hide the other logins.
        continue;
      }
    }
    return {
      ...mapHarnesses(availabilityFor),
      droid: { ...availabilityFor('droid'), profileModels, renewableLogins },
    };
  }

  private async harness(provider: ProviderKind, profile?: DroidProfile) {
    const [catalog, { harnesses }] = await Promise.all([
      this.sessions.catalog(),
      this.manager.harnessLimits.read(provider),
    ]);
    const status = catalog.find((entry) => entry.provider === provider);
    const login = provider === 'droid' ? (profile ?? 'main') : null;
    const row = harnesses.find((entry) => entry.profile === login);
    const limit = { overLimit: row?.state === 'over', resetAt: row && limitReset(row) };
    // A CLI login can renew an expired token on launch even when usage is unreadable.
    if (status?.readiness !== 'ready' || (profile && !enabledDroidProfiles().includes(profile)))
      return { available: false as const, ...limit };
    const selection =
      provider === 'droid' && profile
        ? altSelection(this.manager.altCatalog(profile), status)
        : status;
    const { defaultModel } = modelChoice(selection);
    if (!defaultModel) return { available: false as const, ...limit };
    return {
      available: true as const,
      ...limit,
      models: selection.models,
      defaultModel,
    };
  }

  private worker(projectId: string, workerId: string, appSessionId?: string): Worker | undefined {
    const worker = workersOf(this.projects.find(projectId)?.tasks ?? []).find(
      (w) => w.id === workerId,
    );
    if (!worker?.worktree || !worker.branch || !worker.modelId) return;
    const live = appSessionId !== undefined && this.sessions.isLive(appSessionId);
    const range = this.portRanges.get(workspaceKey(projectId, workerId));
    return {
      harness: worker.harness,
      model: worker.modelId,
      branch: worker.branch,
      worktree: worker.worktree,
      ports: range ? portRangeEnv(range).DROIDEX_PORT_RANGE : worker.ports,
      activity: live ? (this.sessions.get(appSessionId)?.streaming ? 'busy' : 'idle') : 'stopped',
      pending: live ? this.pending(appSessionId) : [],
    };
  }

  private pending(appSessionId: string): Pending[] {
    const pending: Pending[] = this.permissions(appSessionId);
    for (const question of this.questions.get(appSessionId)?.values() ?? []) {
      if (!question.questions.length) continue;
      const [asked] = question.questions;
      pending.push({
        kind: 'question',
        requestId: question.requestId,
        summary: questionSummary(question),
        options: question.questions.length === 1 ? asked.options.map(({ label }) => label) : [],
      });
    }
    return pending;
  }

  private async startWorker(
    projectId: string,
    input: StartInput,
    bind: Bind,
    current: () => boolean,
  ) {
    const isCurrent = () => !this.closed && current();
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
    const record = this.projects.leadRecord(projectId);
    const key = workspaceKey(projectId, input.workerId);
    if (this.startingWorkers.has(key) || this.doneAutoFixes.has(key))
      throw new Error(`${input.taskId} is still starting.`);
    if (this.portUsers.has(key))
      throw new Error(`Close ${input.taskId}'s previous worker chat before restarting.`);
    const task = record.tasks.find((t) => t.id === input.taskId);
    const existing = task?.workers.find((w) => w.id === input.workerId);
    let created: ThreadWorkspace | undefined;
    let started = false;
    const removeUnstartedWorktree = async () => {
      const workspace = created;
      if (
        !workspace ||
        this.portUsers.has(key) ||
        workersOf(this.projects.find(projectId)?.tasks ?? []).some(
          (worker) => worker.worktree === workspace.cwd,
        )
      )
        return;
      created = undefined;
      await removeThreadWorkspace(record.cwd, workspace).catch((error: unknown) => {
        console.error(`Could not remove ${input.taskId}'s unused worktree:`, error);
      });
    };
    const bindWorkspace: Bind = (assignment) =>
      bind({
        ...assignment,
        baseCommit: created?.baseCommit ?? existing?.baseCommit,
        ...(created && { removeUnstartedWorktree }),
      });
    this.startingWorkers.add(key);
    try {
      let workspace;
      if (existing || input.restart) {
        if (
          !existing?.worktree ||
          !existing.branch ||
          !(await stat(existing.worktree).catch(() => undefined))?.isDirectory()
        )
          throw new Error(
            `${existing?.id ?? input.workerId}'s worktree is gone, so it cannot be continued.`,
          );
        workspace = { worktree: existing.worktree, branch: existing.branch };
      } else {
        if (record.integrationBranch && !input.reviewBase)
          await updateIntegrationCheckout(record.cwd, record.integrationBranch);
        created = await createThreadWorkspace({
          cwd: record.cwd,
          title: input.taskId,
          base: input.reviewBase,
          branch: `project-${projectId.slice(0, 8)}-${input.taskId}-${input.workerId}`,
        });
        workspace = { worktree: created.cwd, branch: created.branch };
      }
      if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
      if (input.queue) {
        const queued = { ...workspace, ports: null };
        await bindWorkspace(queued);
        started = true;
        return queued;
      }
      const [ports] = await Promise.all([
        this.portRanges.allocate(key),
        this.loadDefaultBranch(record.cwd),
      ]);
      if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
      const assignment = {
        worktree: workspace.worktree,
        branch: workspace.branch,
        ports,
      };
      const opened = await this.openWorker(projectId, input, assignment, bindWorkspace, isCurrent);
      started = Boolean(opened);
      return opened;
    } finally {
      this.startingWorkers.delete(key);
      this.releaseUnusedPorts(projectId);
      if (!started) await removeUnstartedWorktree();
    }
  }

  /**
   * Opens the worker's chat with its brief as the first prompt. Null once a
   * refused start cannot run; 'unknown' when the worker may have taken the
   * brief, or could not be stopped.
   */
  private async openWorker(
    projectId: string,
    input: StartInput,
    { worktree, branch, ports }: { worktree: string; branch: string; ports: PortRange },
    bind: Bind,
    isCurrent: () => boolean,
  ) {
    const assignment = { worktree, branch, ports: portRangeEnv(ports).DROIDEX_PORT_RANGE };
    const opened = await this.sessions.open(
      {
        title: `${this.projects.leadRecord(projectId).name}: ${input.taskId}`,
        provider: input.harness,
        modelId: input.model,
        ...(input.effort ? { reasoningEffort: input.effort } : {}),
        ...(input.ultracode ? { ultracode: true } : {}),
        ...(input.profile ? { droidProfile: input.profile } : {}),
        // Claude's medium is its auto mode, whose model checker refuses every
        // shell call while it is rate-limited. At full access DROIDEX's own
        // review hook still turns gated actions into Project approvals.
        autonomy: input.harness === 'claude' ? 'high' : 'medium',
        cwd: assignment.worktree,
        project: { projectId, role: 'worker', taskId: input.taskId, workerId: input.workerId },
      },
      async ({ appSessionId }) => {
        if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
        return bind({ ...assignment, appSessionId });
      },
      isCurrent,
    );
    if (!opened) return opened;
    const { appSessionId } = opened.session;
    if (opened.receipt.status === 'accepted') return { ...assignment, appSessionId };
    if (opened.receipt.status === 'unknown') return 'unknown';
    try {
      await this.manager.handle({ type: 'session.close', appSessionId });
    } catch (error) {
      // A worker that may still run keeps its slot, brief and worktree.
      console.error(`Could not stop ${input.taskId}'s worker after its start failed:`, error);
      return 'unknown';
    }
    return null;
  }

  private async messageWorker(
    appSessionId: string,
    message: string,
    isCurrent: () => boolean,
  ): Promise<'now' | 'next-turn' | 'unknown'> {
    const worker = this.sessions.get(appSessionId);
    if (worker?.streaming && (await this.sessions.steer(appSessionId, message, isCurrent, false)))
      return 'now';
    const receipt = await this.sessions.deliver(appSessionId, message, isCurrent);
    if (receipt.status === 'accepted') return 'next-turn';
    // It may have landed, so it counts as sent: sending it again could repeat it.
    if (receipt.status === 'unknown') return 'unknown';
    throw new Error(
      'error' in receipt
        ? receipt.error
        : 'The worker could not take the message now. Try again after its turn.',
    );
  }

  private answerWorker(
    appSessionId: string,
    requestId: string,
    answer: Answer,
    isCurrent: () => boolean,
  ): void {
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was answered.');
    const asked = this.questions.get(appSessionId)?.get(requestId)?.questions;
    if (!asked?.length) throw new Error('That question is no longer waiting.');
    const words = 'option' in answer ? answer.option : answer.text;
    const replies = asked.length === 1 ? [words] : words.split(/\r?\n/);
    if (
      replies.length > asked.length ||
      asked.some((field, i) => {
        if ('optional' in field && field.optional) return false;
        const reply = replies.at(i);
        return (
          reply === undefined ||
          (!reply.trim() && !field.options.some((opt) => opt.label === reply))
        );
      })
    )
      throw new Error('Give one non-empty line per required question in text, in order.');
    const landed = this.manager.answerQuestion(
      appSessionId,
      requestId,
      replies.map((reply, i) => {
        const { index, question, options } = asked[i];
        return {
          index,
          question,
          answer: options.length || asked.length === 1 ? reply : reply.trim(),
        };
      }),
    );
    this.questions.get(appSessionId)?.delete(requestId);
    if (!landed) throw new Error('That request was already answered.');
    this.noteAnswer(appSessionId, requestId, 'lead');
  }

  /** Settles a gate the user answered from the lead's chat; resolves to what the answer is kept under. */
  async answerGate(
    projectId: string,
    waitingId: string,
    decision: 'Approve' | 'Deny',
  ): Promise<string> {
    let prompt: string | undefined;
    const answered = await this.projects.answerGate(
      projectId,
      waitingId,
      decision,
      async (gate, answer, signal) => {
        const { appSessionId, assignmentId, step } = gate;
        const isCurrent = () =>
          !signal.aborted &&
          this.currentAssignment(appSessionId, assignmentId, 'requestId' in step);
        if (!isCurrent()) throw new Error('This Project worker is no longer active.');
        const approved = answer === 'Approve';
        if ('requestId' in step) {
          const pending = this.manager.projectInteractions
            .pendingApprovals(appSessionId)
            .find(({ request }) => request.requestId === step.requestId);
          if (!pending) return false;
          prompt = recordedPermissionPrompt(pending.request, gate.text);
          return this.manager.projectInteractions.respondToApproval(
            appSessionId,
            step.requestId,
            approved ? 'proceed_once' : 'refuse',
            true,
          );
        }
        const message = approved
          ? `Approved by the user: ${step.what}. Run it once.`
          : 'Denied by the user.';
        await this.messageWorker(
          appSessionId,
          `From DROIDEX, not the user:\n\n${message}`,
          isCurrent,
        );
        return true;
      },
      ({ appSessionId, assignmentId, step }) => {
        if (
          !this.currentAssignment(appSessionId, assignmentId, 'requestId' in step) ||
          !this.sessions.get(appSessionId)
        )
          return;
        if ('requestId' in step && !this.sessions.pendingApproval(appSessionId, step.requestId))
          return;
        return this.findWorker(appSessionId)?.worktree;
      },
    );
    if (!('requestId' in answered.step)) this.routePermission(answered.appSessionId);
    return prompt ?? answered.text;
  }

  /**
   * A turn that failed, classified by its last error. A limit that resets
   * within the hour sets a wake and keeps the harness; anything else pauses
   * the work for the user's tap. Nothing here ever moves work to another harness.
   */
  private sessionFailed(
    appSessionId: string,
    { text, errorKind, resetsAt }: Pick<TranscriptEvent, 'text' | 'errorKind' | 'resetsAt'>,
  ): void {
    const harness = this.sessions.get(appSessionId)?.provider;
    if (!harness) return;
    const failure = classifyHarnessFailure({ harness, message: text, errorKind, resetsAt });
    if (!failure) return;
    const led = this.ledBy(appSessionId);
    if (led) {
      this.handleFailure(led, appSessionId, () => this.leadFailed(led, appSessionId, failure));
      return;
    }
    const found = this.findWorker(appSessionId);
    if (!found || (found.worker.resumeState ?? found.worker.state) !== 'working') return;
    const { projectId, taskId, worker } = found;
    this.handleFailure(projectId, appSessionId, () =>
      this.workerFailed(projectId, taskId, found.taskTitle, { ...worker, appSessionId }, failure),
    );
  }

  private handleFailure(projectId: string, appSessionId: string, handle: () => Promise<void>) {
    if (this.closed || this.failing.has(appSessionId)) return;
    this.failing.add(appSessionId);
    void handle()
      .catch((error: unknown) => {
        this.failed(projectId, `Could not handle a harness failure: ${errorMessage(error)}`);
      })
      .finally(() => this.failing.delete(appSessionId));
  }

  private async workerFailed(
    projectId: string,
    taskId: string,
    taskTitle: string | undefined,
    worker: ProjectWorker & { appSessionId: string },
    failure: HarnessFailure,
  ): Promise<void> {
    const { appSessionId, modelId } = worker;
    if (failure.wakeAt !== undefined) {
      const taskName = taskTitle ? `${taskTitle} (${taskId})` : taskId;
      const title = worker.title ?? taskTitle;
      const workerName = title ? `${title} (${worker.id})` : worker.id;
      await this.projects.setWake(
        projectId,
        {
          kind: 'time',
          at: failure.wakeAt,
          note: `${taskName}: ${failure.summary} DROIDEX continues ${workerName} on ${names[failure.harness]} then.`,
          resumes: appSessionId,
        },
        undefined,
        true,
      );
      return;
    }
    const key = workspaceKey(projectId, worker.id);
    const retry = failure.kind === 'crash' && !this.retried.has(key);
    await this.endWorker(projectId, worker);
    if (retry && modelId) {
      this.retried.add(key);
      try {
        const restarted = await this.relaunchWorker(
          projectId,
          taskId,
          worker,
          this.sameLaunch(worker, appSessionId, modelId),
        );
        if (restarted) return;
      } catch (error) {
        // The task still pauses for the user, who sees why it stopped.
        console.warn(`Could not restart ${taskId} after it crashed:`, error);
      }
    }
    const stopped: WorkerFailure = {
      harness: failure.harness,
      summary: failure.summary,
      ...(failure.resetsAt !== undefined && { resetsAt: failure.resetsAt }),
    };
    const paused = this.stoppedRun(projectId, taskId, worker);
    if (!paused) return;
    if (!(await this.handoffStale(projectId, taskId, paused))) {
      await this.offerMove(projectId, taskId, worker, stopped, true);
      return;
    }
    if (await this.hasTranscript(appSessionId)) {
      try {
        await this.startRescue(projectId, taskId, paused, stopped, () => this.isActive(projectId));
        return;
      } catch (error) {
        console.warn(`Could not start a rescue for ${taskId}:`, error);
      }
    }
    await this.offerMove(projectId, taskId, worker, stopped, false);
  }

  /** Ends the failed worker's chat and pauses it, keeping its worktree and transcript. */
  private async endWorker(projectId: string, worker: ProjectWorker): Promise<void> {
    if (worker.appSessionId) {
      this.projects.interruptGateRequests(worker.appSessionId);
      await this.closeSession(worker.appSessionId);
    }
    await this.projects.releaseWorker(projectId, worker.id, 'paused', worker);
  }

  private async closeSession(appSessionId: string): Promise<void> {
    if (this.sessions.isLive(appSessionId))
      await this.manager.handle({ type: 'session.close', appSessionId });
  }

  private pausedWorker(projectId: string, taskId: string, workerId: string) {
    const worker = this.projects
      .find(projectId)
      ?.tasks.find((t) => t.id === taskId)
      ?.workers.find((w) => w.id === workerId);
    return worker?.state === 'paused' ? worker : undefined;
  }

  /** The worker paused after this run of it stopped, and not after a later one. */
  private stoppedRun(
    projectId: string,
    taskId: string,
    run: Pick<ProjectWorker, 'id' | 'appSessionId'>,
  ) {
    const worker = this.pausedWorker(projectId, taskId, run.id);
    return worker?.appSessionId === run.appSessionId ? worker : undefined;
  }

  private isActive(projectId: string): boolean {
    const record = this.projects.find(projectId);
    return !this.closed && record !== undefined && record.archivedAt === undefined;
  }

  private async handoffStale(projectId: string, taskId: string, worker: ProjectWorker) {
    const updatedAt = await this.projects.handoffTime(projectId, taskId, worker.id);
    const changes =
      updatedAt !== undefined && worker.worktree
        ? await readWorktreeChanges(worker.worktree)
        : undefined;
    return staleReason(updatedAt, changes) !== null;
  }

  /**
   * Restarts a paused worker in its own worktree: on its harness after a crash,
   * or on the one the user tapped. Returns the new assignment once admitted.
   */
  private async relaunchWorker(
    projectId: string,
    taskId: string,
    run: Pick<ProjectWorker, 'id' | 'appSessionId'>,
    launch: Omit<QueuedWorkerLaunch, 'restart'>,
  ): Promise<string | undefined> {
    const workerId = run.id;
    const isCurrent = () => this.isActive(projectId);
    const checkCurrent = () => {
      if (!isCurrent()) throw new Error('This Project is no longer active.');
    };
    const [plan, brief] = await Promise.all([
      this.projects.readPlan(projectId),
      this.projects.readBrief(projectId, taskId, workerId),
    ]);
    checkCurrent();
    const parsed = brief && parseBrief(brief.content, taskId);
    if (!plan || !brief || !parsed?.ok) throw new Error(`${taskId}'s brief is missing or invalid.`);
    const worker = this.stoppedRun(projectId, taskId, run);
    if (!worker) throw new Error(`${taskId} is no longer paused.`);
    const { tasks } = this.projects.leadRecord(projectId);
    const launched = await launchWorker(
      this.projects,
      projectId,
      (settings, bind) => this.startWorker(projectId, settings, bind, isCurrent),
      {
        settings: {
          taskId,
          workerId,
          label: worker.label,
          ...launch,
          queue: this.projects.workerSlots(projectId, tasks).admission(workerId).state === 'queued',
          restart: true,
        },
        previous: worker,
        planVersion: plan.version,
        baseVersion: brief.version,
        brief: parsed.value,
        checkCurrent,
      },
    );
    if (!launched) return undefined;
    return workersOf(this.projects.find(projectId)?.tasks ?? []).find((w) => w.id === workerId)
      ?.assignmentId;
  }

  /** Raises or refreshes the failure item for this stopped run, with the harnesses it can move to. */
  private async offerMove(
    projectId: string,
    taskId: string,
    run: Pick<ProjectWorker, 'id' | 'appSessionId'>,
    failure: WorkerFailure | undefined,
    handoffCurrent: boolean,
  ): Promise<void> {
    const record = this.projects.find(projectId);
    const task = record?.tasks.find((t) => t.id === taskId);
    const worker = this.stoppedRun(projectId, taskId, run);
    const prior = record?.waiting.find(
      (item) => item.kind === 'failure' && item.taskId === taskId && item.workerId === run.id,
    );
    if (!record || !task || !worker || task.rescue || (!failure && !prior)) return;
    const [plan, files, { harnesses }, availability] = await Promise.all([
      this.projects.readPlan(projectId),
      this.projects.readTeam(projectId, taskId, 'team'),
      this.manager.harnessLimits.read(),
      this.availability(),
    ]);
    const parsed = plan && parsePlan(plan.content);
    const spec = parsed?.ok ? parsed.value.tasks.find((t) => t.id === taskId) : undefined;
    const from = failure?.harness ?? worker.harness;
    const moves =
      parsed?.ok && spec
        ? moveChoices(
            routeTask({
              taskId,
              plan: parsed.value,
              team: { routing: parseTeamRouting(files.at(0)?.content ?? '') },
              limits: harnesses,
              availability,
            }).options,
            from,
            { tasks: record.tasks, plan: parsed.value, spec, label: worker.label },
          )
        : [];
    const reset = failure?.resetsAt;
    const offer = failureOffer(
      moves,
      reset === undefined ? undefined : { harness: from, at: reset },
    );
    const title = spec?.title ?? task.title;
    const taskName = title ? `${title} (${taskId})` : taskId;
    const text = failure
      ? `${taskName} stopped on ${names[from]}: ${failure.summary} ${
          handoffCurrent
            ? 'HANDOFF.md is current.'
            : 'HANDOFF.md may be behind its worktree, and no rescue could rewrite it.'
        }`
      : (prior?.text ?? '');
    await this.projects.offerFailure(
      projectId,
      { taskId, workerId: worker.id, workerAppSessionId: run.appSessionId, text, ...offer },
      () => {
        if (!this.isActive(projectId) || !this.stoppedRun(projectId, taskId, run))
          throw new Error(`${taskId} is no longer paused.`);
      },
    );
  }

  /**
   * The lead's chat failed. Its wakes are held from now, with any its failed
   * turn took; workers keep running. A near reset continues the same lead.
   */
  private async leadFailed(
    projectId: string,
    failedLead: string,
    failure: HarnessFailure,
  ): Promise<void> {
    await this.projects.holdLead(projectId, failedLead);
    const held = () => {
      const record = this.projects.find(projectId);
      return (
        this.isActive(projectId) &&
        record?.lead.appSessionId === failedLead &&
        record.heldLead === failedLead
      );
    };
    const checkHeld = () => {
      if (!held()) throw new Error('The lead was restarted or answered meanwhile.');
    };
    if (failure.wakeAt !== undefined) {
      if (!held()) return;
      await this.projects.setWake(
        projectId,
        {
          kind: 'time',
          at: failure.wakeAt,
          note: `You stopped: ${failure.summary} Carry on from where you were.`,
          resumes: failedLead,
        },
        checkHeld,
        true,
      );
      return;
    }
    const [{ harnesses }, availability] = await Promise.all([
      this.manager.harnessLimits.read(),
      this.availability(),
    ]);
    if (!held()) return;
    // The lead has no Droid profile of its own, so only main logins can take it.
    const leads = rankHarnesses({ limits: harnesses, availability })
      .options.filter(({ profile }) => !profile || profile === 'main')
      .map(({ harness, model, reason }) => ({
        label: reason,
        choice: { kind: 'restart-lead' as const, harness, model },
      }));
    const reset = failure.resetsAt;
    const offer = failureOffer(
      leads,
      reset === undefined ? undefined : { harness: failure.harness, at: reset },
    );
    await this.projects.offerFailure(
      projectId,
      {
        text: `The lead stopped on ${names[failure.harness]}: ${failure.summary} Workers keep running and their reports wait. Pick a harness for a new lead.`,
        ...offer,
      },
      checkHeld,
    );
  }

  /**
   * The user's tap on one of a failure item's choices, or words of theirs or
   * Bot's, which go to the lead. Either holds the item, so a tap and words from
   * another window cannot both act on it.
   */
  async answerFailure(
    projectId: string,
    waitingId: string,
    answer: string,
    from?: 'bot',
  ): Promise<void> {
    const item = this.projects.leadRecord(projectId).waiting.find(({ id }) => id === waitingId);
    if (item?.kind !== 'failure' || !item.choices)
      throw new Error('That is no longer waiting on you.');
    const index = item.options.indexOf(answer);
    const choice = index < 0 ? undefined : item.choices.at(index);
    if (this.tapping.has(waitingId)) throw new Error('That choice is already being carried out.');
    this.tapping.add(waitingId);
    try {
      if (choice) await this.carryOut(projectId, item, choice);
      else await this.projects.answer(projectId, waitingId, answer, from);
    } finally {
      this.tapping.delete(waitingId);
    }
  }

  private async carryOut(
    projectId: string,
    item: Extract<ProjectWaiting, { kind: 'failure' }>,
    choice: FailureChoice,
  ): Promise<void> {
    switch (choice.kind) {
      case 'keep-paused':
        // The worker stays paused, and a failed lead stays held, until the user acts.
        if (!(await this.projects.settleWaiting(projectId, item.id)))
          throw new Error('That is no longer waiting on you.');
        return;
      case 'wait': {
        const { taskId, workerId, workerAppSessionId } = item;
        const run = workerId && { id: workerId, appSessionId: workerAppSessionId };
        if (taskId && !(run && this.stoppedRun(projectId, taskId, run)))
          throw new Error(`${taskId} is no longer paused.`);
        const resumes = run ? workerAppSessionId : this.projects.leadRecord(projectId).heldLead;
        await this.projects.setWake(
          projectId,
          {
            kind: 'time',
            at: choice.at,
            note: `The user chose to wait for the reset. ${item.text}`,
            ...(resumes && { resumes }),
          },
          () => {
            if (!this.projects.leadRecord(projectId).waiting.some(({ id }) => id === item.id))
              throw new Error('That is no longer waiting on you.');
          },
          true,
        );
        await this.projects.settleWaiting(projectId, item.id);
        return;
      }
      case 'restart-lead':
        this.restartedLeads.add(projectId);
        await this.projects.restartLead(
          projectId,
          item.id,
          { provider: choice.harness, modelId: choice.model },
          `${NEW_LEAD}, in place of a lead that stopped. ${item.text} Carry on from LEAD.md, TEAM.md and PLAN.md above.`,
        );
        this.queue.kick(projectId);
        return;
      case 'move':
        await this.moveTask(projectId, item, choice);
        return;
    }
  }

  /** The user's move: PLAN.md takes the new harness and the worker restarts on it in its worktree. */
  private async moveTask(
    projectId: string,
    {
      id: waitingId,
      taskId,
      workerId,
      workerAppSessionId,
    }: Extract<ProjectWaiting, { kind: 'failure' }>,
    { harness, model, profile }: Extract<FailureChoice, { kind: 'move' }>,
  ): Promise<void> {
    if (!taskId || !workerId) throw new Error('This item has no task to move.');
    const name = names[harness];
    const run = { id: workerId, appSessionId: workerAppSessionId };
    const checkStopped = () => {
      if (!this.stoppedRun(projectId, taskId, run))
        throw new Error(`${taskId} is no longer paused.`);
    };
    checkStopped();
    if (this.projects.leadRecord(projectId).tasks.find((t) => t.id === taskId)?.rescue)
      throw new Error(`A rescue for ${taskId} is still running. Try again once it reports.`);
    const info = await this.harness(harness, profile);
    const offered = info.available && catalogModel(info.models, model) ? model : undefined;
    const launch = {
      harness,
      model: workerModel(harness, info, offered),
      profile,
      moved: true as const,
    };
    const previous = await this.projects.setTaskHarness(projectId, taskId, harness, checkStopped);
    let started: string | undefined;
    try {
      started = await this.relaunchWorker(projectId, taskId, run, launch);
    } finally {
      // The worker did not start on the new harness, so PLAN.md goes back with it.
      if (!started)
        await this.projects.setTaskHarness(projectId, taskId, previous, () => undefined);
    }
    if (!started) throw new Error(`${taskId} could not start on ${name} now. Try again.`);
    this.retried.delete(workspaceKey(projectId, workerId));
    await this.projects.settleWaiting(projectId, waitingId);
  }

  private rescueOf(appSessionId: string) {
    for (const { id: projectId } of this.projects.list())
      for (const task of this.projects.find(projectId)?.tasks ?? [])
        if (task.rescue?.appSessionId === appSessionId)
          return { projectId, taskId: task.id, rescue: task.rescue };
    return undefined;
  }

  private async hasTranscript(appSessionId: string): Promise<boolean> {
    try {
      return (await this.transcript(appSessionId)).length > 0;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
      throw error;
    }
  }

  private async transcript(appSessionId: string): Promise<TranscriptEvent[]> {
    const session = this.sessions.get(appSessionId);
    if (!session) return [];
    return readWorkerTranscript(session);
  }

  /** The cheapest capable model on a harness with room that can run a rescue. */
  private async rescueHarness() {
    const [{ harnesses }, availability] = await Promise.all([
      this.manager.harnessLimits.read(),
      this.availability(true),
    ]);
    const { options } = rankHarnesses(
      {
        limits: harnesses,
        availability,
        conflict: (harness) => (runsRescue(harness) ? undefined : 'cannot run a rescue'),
      },
      'cost',
    );
    return options.at(0);
  }

  private async startRescue(
    projectId: string,
    taskId: string,
    worker: ProjectWorker,
    failure: WorkerFailure | undefined,
    isCurrent: () => boolean,
  ): Promise<{ harness: ProviderKind; model: string; appSessionId: string }> {
    const without = PROJECT_HARNESSES.filter((harness) => !runsRescue(harness)).map(
      (harness) => names[harness],
    );
    const noRoom = `No harness with room can run a rescue right now${
      without.length ? ` (${without.join(', ')} can't run one)` : ''
    }. Try again after a reset.`;
    const choice = await this.rescueHarness();
    if (!choice) throw new Error(noRoom);
    const { appSessionId: workerAppSessionId } = worker;
    if (!worker.worktree || !workerAppSessionId)
      throw new Error(
        `${worker.id}'s worktree or transcript is gone, so there is nothing to rescue.`,
      );
    const [brief, handoff] = await Promise.all([
      this.projects.readBrief(projectId, taskId, worker.id),
      this.projects.readHandoff(projectId, taskId, worker.id),
    ]);
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
    const { harness, model } = choice;
    const profile = choice.profile && choice.profile !== 'main' ? choice.profile : undefined;
    const folder = workerFolder(taskId, worker.id);
    const prompt = [
      `You are the rescue agent for ${taskId}. Its worker ${worker.id} (${worker.label}, ${names[worker.harness]}) stopped${failure ? ` (${failure.summary})` : ''}, and its HANDOFF.md at ${folder}/HANDOFF.md is behind this worktree.`,
      'Read its transcript with read_transcript and look at this worktree, read-only, then call report once with a fresh HANDOFF.md.',
      PROJECT_PROSE_GUIDE,
      `BRIEF.md (${folder}/BRIEF.md):\n\n${brief?.content ?? 'missing'}`,
      `HANDOFF.md as it stands:\n\n${handoff?.content ?? 'none yet'}`,
    ].join('\n\n');
    const opened = await this.sessions.open(
      {
        title: `${this.projects.leadRecord(projectId).name}: ${taskId} rescue`,
        provider: harness,
        modelId: model,
        ...(profile && { droidProfile: profile }),
        // Codex reads 'off' as its read-only sandbox; the other harnesses lose their write tools by role.
        autonomy: 'off',
        cwd: worker.worktree,
        project: { projectId, role: 'rescue', taskId },
      },
      async ({ appSessionId }) => {
        if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
        await this.projects.beginRescue(projectId, taskId, {
          appSessionId,
          workerId: worker.id,
          workerAppSessionId,
          ...(failure && { failure }),
        });
        return prompt;
      },
      isCurrent,
    );
    if (!opened) throw new Error(noRoom);
    const { appSessionId } = opened.session;
    if (opened.receipt.status !== 'accepted' && opened.receipt.status !== 'unknown') {
      await this.closeSession(appSessionId);
      await this.projects.endRescue(projectId, taskId, appSessionId);
      throw new Error(`The rescue for ${taskId} did not start.`);
    }
    return { harness, model, appSessionId };
  }

  private rescueToolPort(
    { projectId, taskId }: Extract<ProjectRole, { role: 'rescue' }>,
    session: ProjectSessionRef,
  ): RescueToolPort {
    return {
      current: () => {
        const harness = session.id ? this.sessions.get(session.id)?.provider : undefined;
        return session.isCurrent() && harness ? { appSessionId: session.id, harness } : undefined;
      },
      transcript: (appSessionId) => this.transcript(appSessionId),
      finished: (rescue) => {
        // Let the report handler return before closing its own MCP server.
        setImmediate(() => {
          this.closeSession(rescue.appSessionId).catch((error: unknown) => {
            this.failed(projectId, `Could not close ${taskId}'s rescue: ${errorMessage(error)}`);
          });
        });
        this.afterRescue(projectId, taskId, rescue, true);
      },
    };
  }

  private closedRescue(appSessionId: string): void {
    const found = this.rescueOf(appSessionId);
    if (!found) return;
    void this.rescueEnded(found.projectId, found.taskId, appSessionId).catch((error: unknown) => {
      this.failed(
        found.projectId,
        `Could not end ${found.taskId}'s rescue: ${errorMessage(error)}`,
      );
    });
  }

  /** A rescue that ended without its report: the task waits for the user with the handoff it has. */
  private async rescueEnded(projectId: string, taskId: string, appSessionId: string) {
    const rescue = await this.projects.endRescue(projectId, taskId, appSessionId);
    if (rescue) this.afterRescue(projectId, taskId, rescue, false);
  }

  private afterRescue(
    projectId: string,
    taskId: string,
    rescue: ProjectRescue,
    rewritten: boolean,
  ): void {
    const run = { id: rescue.workerId, appSessionId: rescue.workerAppSessionId };
    void this.offerMove(projectId, taskId, run, rescue.failure, rewritten).catch(
      (error: unknown) => {
        this.failed(projectId, `Could not offer ${taskId}'s move: ${errorMessage(error)}`);
      },
    );
  }

  private async interruptWorker(
    appSessionId: string,
    mode: 'turn' | 'end',
    isCurrent: () => boolean,
  ): Promise<void> {
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was stopped.');
    const turn = this.workerTurns.get(appSessionId);
    if (mode === 'end') this.markWorkerInterrupted(appSessionId);
    const settle =
      mode === 'turn' && turn && !turn.ended ? this.beginTurnAction(appSessionId, turn) : undefined;
    this.projects.interruptGateRequests(appSessionId);
    try {
      await this.manager.interruptProjectTurn(appSessionId);
    } catch (error) {
      // Closing ends the turn as well, so a refused Stop must not keep the worker open.
      if (mode === 'turn') {
        settle?.(false);
        throw error;
      }
    }
    settle?.(true);
    if (mode === 'turn') return;
    if (!isCurrent()) throw new Error('This lead was replaced. The worker was not ended.');
    // The session ends but its transcript and worktree stay for a restart.
    await this.manager.handle({ type: 'session.close', appSessionId });
  }

  private noteAnswer(appSessionId: string, requestId: string, by: 'user' | 'lead'): void {
    this.answered.set(`${appSessionId}/${requestId}`, { by, at: Date.now() });
  }

  /**
   * A queued start opened no session, so it ran nothing. A session that used
   * tokens took its brief. Anything else is unknown: history leaves out a
   * Droid chat that took its prompt but has not answered, and some harnesses
   * report no usage.
   */
  private startEvidence(task: ProjectWorker): 'accepted' | 'refused' | 'unknown' {
    if (!task.appSessionId) return 'refused';
    const summary = this.sessions.get(task.appSessionId);
    return summary && (summary.tokensIn > 0 || summary.tokensOut > 0) ? 'accepted' : 'unknown';
  }

  private async loadDefaultBranch(cwd: string): Promise<void> {
    if (this.defaultBranches.has(cwd)) return;
    const ref = await git(cwd, ['symbolic-ref', 'refs/remotes/origin/HEAD'], 5_000).catch(
      () => undefined,
    );
    this.defaultBranches.set(cwd, ref?.replace(/^refs\/remotes\/origin\//, ''));
  }

  private async restorePorts(projectId: string) {
    const record = this.projects.find(projectId);
    if (!record) return;
    await this.loadDefaultBranch(record.cwd);
    for (const { id } of workersOf(record.tasks)) {
      const task = workersOf(this.projects.find(projectId)?.tasks ?? []).find((w) => w.id === id);
      if (this.isClosed() || !task || !holdsPorts(task)) continue;
      const ports = parsePortRange(task.ports);
      if (!ports) continue;
      if (!(await this.portRanges.reserve(workspaceKey(projectId, id), ports)))
        console.warn(`Project ${projectId}: ${id}'s saved port range is in use.`);
      this.releaseUnusedPorts(projectId);
    }
  }

  private isClosed(): boolean {
    return this.closed;
  }
}

function altSelection(alt: ReturnType<Manager['altCatalog']>, main: ProviderStatus) {
  if (alt.models.length) return alt;
  // Before the first Alt session, only the shared catalog is available.
  return main.models.some(({ id }) => id === alt.defaultModelId)
    ? { models: main.models, defaultModelId: alt.defaultModelId }
    : main;
}

function questionSummary({ questions }: SessionQuestion) {
  return questions
    .map(({ question, options }, i) => {
      const prefix = questions.length > 1 ? `${String(i + 1)}. ` : '';
      const choices = options.map(({ label }) => label).join(', ');
      return `${prefix}${question}${choices ? ` (${choices})` : ''}`;
    })
    .join('\n');
}

function modelRank({ id, costTier }: ProviderStatus['models'][number]) {
  const tier = costTier?.trim().toLowerCase();
  if (tier === 'free' || tier === 'included') return 0;
  if (tier === 'low') return 1;
  if (tier === 'medium') return 2;
  if (tier === 'high' || tier === 'priority') return 3;
  const { cost } = classifyModelCost(id);
  if (cost !== 'unknown') return ['free', 'low', 'medium', 'high'].indexOf(cost);
  if (/haiku|mini|nano|flash/i.test(id)) return 1;
  if (/opus|priority/i.test(id)) return 3;
  return 2;
}

function modelChoice(status?: Pick<ProviderStatus, 'models' | 'defaultModelId'>, cheapest = false) {
  let model =
    status?.models.find(({ id }) => id === status.defaultModelId) ??
    status?.models.find(({ isDefault }) => isDefault) ??
    status?.models.at(0);
  if (cheapest && status && model) {
    let bestTier = Infinity;
    let bestInput = Infinity;
    let bestOutput = Infinity;
    for (const candidate of status.models) {
      const tier = modelRank(candidate);
      if (tier > bestTier) continue;
      const price = classifyModelCost(candidate.id);
      const input = price.inputMicrousdPerMtok ?? Infinity;
      const output = price.outputMicrousdPerMtok ?? Infinity;
      if (tier === bestTier && (input > bestInput || (input === bestInput && output >= bestOutput)))
        continue;
      model = candidate;
      bestTier = tier;
      bestInput = input;
      bestOutput = output;
    }
  }
  return {
    defaultModel: model?.id ?? status?.defaultModelId,
    freeModel: !!model && modelRank(model) === 0,
  };
}

function limitReset(row: Awaited<ReturnType<LeadToolPort['limits']>>['harnesses'][number]) {
  const windows = [
    { used: row.five_hour_used_pct, reset: row.five_hour_resets_at },
    { used: row.weekly_used_pct, reset: row.weekly_resets_at },
  ];
  const exhausted = windows.filter(({ used }) => used !== null && used >= 100);
  const resets = (exhausted.length ? exhausted : windows)
    .map(({ reset }) => Date.parse(reset ?? ''))
    .filter(Number.isFinite);
  if (exhausted.length) return resets.length === exhausted.length ? Math.max(...resets) : undefined;
  return resets.length ? Math.min(...resets) : undefined;
}

const readWorktreeChanges: LeadToolPort['workerChanges'] = async (worktree) => {
  try {
    const [committedAt, listing] = await Promise.all([
      git(worktree, ['log', '-1', '--format=%ct'], 5_000),
      git(
        worktree,
        [
          '--no-optional-locks',
          'status',
          '--porcelain=v1',
          '-z',
          '--branch',
          '--no-renames',
          '-uall',
        ],
        5_000,
      ),
    ]);
    const lastCommitAt = Number(committedAt) * 1_000;
    if (!committedAt || !Number.isFinite(lastCommitAt)) return undefined;
    const entries = listing.split('\0').slice(1).filter(Boolean);
    let lastUncommittedChangeAt: number | undefined;
    for (let i = 0; i < entries.length; i += 32) {
      const times = await Promise.all(
        entries.slice(i, i + 32).map(async (entry) => {
          let path = join(worktree, entry.slice(3));
          for (;;) {
            try {
              return (await lstat(path)).mtimeMs;
            } catch (error) {
              if (
                path === worktree ||
                !(
                  error instanceof Error &&
                  'code' in error &&
                  (error.code === 'ENOENT' || error.code === 'ENOTDIR')
                )
              )
                throw error;
              // A deleted path has no timestamp. Its nearest remaining directory records the change.
              path = dirname(path);
            }
          }
        }),
      );
      lastUncommittedChangeAt = Math.max(lastUncommittedChangeAt ?? 0, ...times);
    }
    return { lastCommitAt, lastUncommittedChangeAt };
  } catch {
    return undefined;
  }
};

/** A stopped worker's last session, from DROIDEX's copy or, for Droid, its own session file. */
async function readWorkerTranscript(session: SessionSummary): Promise<TranscriptEvent[]> {
  const { appSessionId, provider, providerSessionId } = session;
  let stored: string;
  if (provider === 'droid') {
    const path = providerSessionId && sessionFilePath(providerSessionId);
    if (!path) return [];
    stored = await readFile(path, 'utf8');
  } else stored = await readProviderTranscript(appSessionId);
  return parseTranscriptLines(
    appSessionId,
    providerSessionId ?? appSessionId,
    stored.split('\n'),
    'primary',
  );
}

function workspaceKey(projectId: string, workerId: string): string {
  return `${projectId}/${workerId}`;
}

function holdsPorts(task: ProjectWorker): boolean {
  return (task.resumeState ?? task.state) === 'working';
}

/**
 * What a permission answer is kept under in the lead's chat: the gate or the
 * request, the file it names and the whole change, so two answers to changes
 * of one file never read alike.
 */
function recordedPermissionPrompt(request: PermissionRequest, gateText?: string): string {
  const path = request.detail.trim();
  const diff = request.diff?.trim() ? request.diff : '';
  if (gateText) {
    const parts = [gateText];
    if (path && !gateText.includes(path)) parts.push(path);
    if (diff && !gateText.includes(diff) && !path.includes(diff)) parts.push(diff);
    return parts.join('\n');
  }
  const title = request.title || 'A worker asks for permission';
  const detail = path && diff && !path.includes(diff) ? `${path}\n${diff}` : path || diff;
  return detail ? `${title}: ${detail}` : title;
}
