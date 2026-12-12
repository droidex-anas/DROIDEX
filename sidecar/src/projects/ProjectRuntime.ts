import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ProviderKind, ServerEvent, SessionQuestion } from '@droidex/protocol';

import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { git, sanitizeSegment } from '../gitWorktrees.js';
import { PROJECT_LEAD_GUIDE, PROJECT_WORKER_GUIDE } from '../sessionGuidance.js';
import type { SessionManager } from '../SessionManager.js';
import { parseBrief } from './formats.js';
import type { LeadToolPort } from './leadTools.js';
import { parsePortRange, portRangeEnv, PortRanges, type PortRange } from './portRanges.js';
import type { ProjectRole } from './projectMcpPolicy.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import {
  roleByMembership,
  type ProjectSessionRef,
  type ProjectSessionTools,
} from './projectSessionTools.js';
import type { ProjectService } from './ProjectService.js';
import { ProjectWakeQueue, type LeadPort } from './ProjectWakeQueue.js';
import type { PullRequestPort } from './pullRequests.js';
import type { ProjectSessions } from './sessions.js';
import {
  createThreadWorkspace,
  removeThreadWorkspace,
  type ThreadWorkspace,
} from './threadWorkspace.js';
import type { ProjectTask } from './types.js';
import type { WorkerToolPort } from './workerTools.js';

type Manager = Pick<
  SessionManager,
  'handle' | 'approveFor' | 'answerQuestion' | 'whenSessionsKnown'
> & {
  readonly chatLaunches: ProjectSessions;
};

type Worker = NonNullable<ReturnType<LeadToolPort['worker']>>;
type Pending = Worker['pending'][number];
type StartInput = Parameters<LeadToolPort['startWorker']>[0];
type Bind = Parameters<LeadToolPort['startWorker']>[1];
type Answer = Parameters<LeadToolPort['answerWorker']>[2];

interface Workspace {
  worktree: string;
  branch: string;
  /** Known for a start made by this run; a session's summary says it otherwise. */
  harness?: ProviderKind;
  model?: string;
  ports?: PortRange;
}

/** What one lead turn was woken with, and what it posted. */
interface Wake {
  messages: readonly { id: string; text: string }[];
  posted: number;
}

interface Update {
  kind: 'result' | 'blocker' | 'summary';
  text: string;
  taskId?: string;
  at: number;
}

/**
 * Runs every Project's chats: it starts and wakes the lead, gives each Project
 * chat its tools, and starts and steers workers for the lead.
 */
export class ProjectRuntime implements LeadPort, ProjectSessionTools {
  private readonly queue: ProjectWakeQueue;
  private readonly workspaces = new Map<string, Workspace>();
  private readonly portRanges = new PortRanges();
  private readonly startingWorkers = new Set<string>();
  private unsubscribePorts?: () => void;
  private readonly wakes = new Map<string, Wake>();
  /** Shown in the Project view in step 5; kept for this run only until then. */
  private readonly updates = new Map<string, Update[]>();
  private readonly questions = new Map<string, Map<string, SessionQuestion>>();
  private readonly answered = new Map<string, { by: 'user' | 'lead'; at: number }>();

  constructor(
    private readonly projects: ProjectService,
    private readonly manager: Manager,
    private readonly pullRequests: PullRequestPort,
    failed: (projectId: string, message: string) => void,
  ) {
    this.queue = new ProjectWakeQueue(projects, this, pullRequests, failed);
  }

  private get sessions(): ProjectSessions {
    return this.manager.chatLaunches;
  }

  /** Before any wake runs: finds the workers' worktrees and settles starts an earlier run left open. */
  async start(): Promise<void> {
    // Until history has loaded, a chat that ran looks like one that never existed.
    await this.manager.whenSessionsKnown();
    await this.projects.reconcileStarts((task) => this.startEvidence(task));
    for (const { id } of this.projects.list()) await this.findWorkspaces(id);
    this.unsubscribePorts = this.projects.onChange((projectId) => {
      const active = new Set(
        this.projects
          .find(projectId)
          ?.tasks.filter(holdsPorts)
          .map(({ id }) => workspaceKey(projectId, id)),
      );
      for (const key of this.portRanges.keys())
        if (key.startsWith(`${projectId}/`) && !active.has(key) && !this.startingWorkers.has(key))
          this.portRanges.release(key);
    });
    this.queue.start();
  }

  close(): void {
    this.unsubscribePorts?.();
    this.queue.close();
  }

  /** Session events that free a lead for its next wake or change what a worker is asking. */
  observe(event: ServerEvent): void {
    switch (event.type) {
      case 'session.updated': {
        const { appSessionId, streaming } = event.session;
        if (streaming) return;
        const project = this.projects
          .list()
          .find(({ id }) => this.projects.find(id)?.lead.appSessionId === appSessionId);
        if (project) this.queue.kick(project.id);
        return;
      }
      case 'question.requested': {
        const { question } = event;
        const asked =
          this.questions.get(question.appSessionId) ?? new Map<string, SessionQuestion>();
        asked.set(question.requestId, question);
        this.questions.set(question.appSessionId, asked);
        if (question.questions.length === 1) {
          const [item] = question.questions;
          this.wakeForWorkerPrompt(
            question.appSessionId,
            question.requestId,
            `is asking a question (${question.requestId}): ${item.question}\nCheck list_agents and reply with answer_agent.`,
          );
        }
        return;
      }
      case 'approval.requested': {
        const { appSessionId, requestId, title, detail } = event.request;
        const summary = detail.trim() ? `${title}: ${detail.trim()}` : title;
        this.wakeForWorkerPrompt(
          appSessionId,
          requestId,
          `is asking for permission (${requestId}): ${summary}\nCheck list_agents and reply with answer_agent, or ask the user if gated.`,
        );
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

  private findWorker(appSessionId: string) {
    for (const { id: projectId } of this.projects.list()) {
      const record = this.projects.find(projectId);
      if (!record || record.archivedAt !== undefined) continue;
      const task = record.tasks.find((task) => task.workerAppSessionId === appSessionId);
      if (task) return { projectId, task };
    }
    return undefined;
  }

  private wakeForWorkerPrompt(appSessionId: string, requestId: string, text: string): void {
    const worker = this.findWorker(appSessionId);
    if (!worker || (worker.task.resumeState ?? worker.task.state) !== 'working') return;
    const {
      projectId,
      task: { id: taskId },
    } = worker;
    void this.projects
      .notifyWorkerPrompt(projectId, taskId, appSessionId, {
        requestId,
        text: `${taskId} ${text}`,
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
    if (!worker) return;
    void this.projects
      .clearWorkerPromptWake(worker.projectId, requestId)
      .catch((error: unknown) => {
        console.error(`Could not clear Project request ${requestId}:`, error);
      });
  }

  workerEnvironment(appSessionId: string): Promise<Readonly<Record<string, string>> | undefined> {
    const worker = this.findWorker(appSessionId);
    const ports =
      worker && (worker.task.resumeState ?? worker.task.state) === 'working'
        ? this.portRanges.get(workspaceKey(worker.projectId, worker.task.id))
        : undefined;
    return Promise.resolve(ports && portRangeEnv(ports));
  }

  /** A start refused for capacity waits for a free slot. */
  capacityChanged(): void {
    for (const { id } of this.projects.list()) this.queue.kick(id);
  }

  serve(session: ProjectSessionRef) {
    const caller =
      (session.clientRef ? this.sessions.launchRole(session.clientRef) : undefined) ??
      roleByMembership(
        this.projects.list().flatMap(({ id }) => this.projects.find(id) ?? []),
        session.id,
      );
    if (!caller) return Promise.resolve(undefined);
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
        server = createProjectMcpServer(
          caller,
          this.projects,
          this.workerToolPort(caller, session),
        );
        break;
      case 'rescue':
        server = createProjectMcpServer(caller, this.projects);
        break;
    }
    return Promise.resolve({ caller, server });
  }

  private workerToolPort(
    { projectId, taskId }: Extract<ProjectRole, { role: 'worker' }>,
    session: ProjectSessionRef,
  ): WorkerToolPort {
    const readAttempt = () => {
      const appSessionId = session.id;
      const task = this.projects.find(projectId)?.tasks.find((entry) => entry.id === taskId);
      const harness = this.sessions.get(appSessionId)?.provider;
      if (task?.workerAppSessionId === appSessionId && task.assignmentId && harness)
        return { appSessionId, assignmentId: task.assignmentId, harness };
      return undefined;
    };
    // A new chat gets its assignment before its first turn, after its server is built.
    const opening = !session.id;
    let attempt = opening ? undefined : readAttempt();
    return {
      currentAttempt() {
        if (!session.isCurrent()) return undefined;
        if (opening) attempt ??= readAttempt();
        return attempt;
      },
    };
  }

  /** A worker whose start was never settled waits for the user, not for its turn to resume. */
  mayContinue(appSessionId: string): Promise<boolean> {
    const unsettled = this.projects
      .list()
      .flatMap(({ id }) => this.projects.find(id)?.tasks ?? [])
      .some((task) => task.pendingStart && task.workerAppSessionId === appSessionId);
    return Promise.resolve(!unsettled);
  }

  async deliver(
    projectId: string,
    prompt: string,
    isCurrent: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    const record = this.projects.leadRecord(projectId);
    const messages = record.inbox.filter((wake) => wake.kind === 'message');
    // OpenCode and Devin take no standing instructions, so every wake repeats the guide.
    const text =
      record.lead.provider === 'opencode' || record.lead.provider === 'devin'
        ? `${PROJECT_LEAD_GUIDE}\n\n${prompt}`
        : prompt;
    const previous = record.lead.appSessionId;
    const receipt = await this.wakeLead(projectId, previous, text, isCurrent);
    // A lead that may have taken the wake may quote its messages.
    if (receipt.status === 'accepted' || receipt.status === 'unknown')
      this.wakes.set(projectId, {
        messages: messages.map(({ id, text: words }) => ({ id, text: words })),
        posted: 0,
      });
    return receipt;
  }

  /** Opens the lead with the wake as its first prompt when it has no chat yet. */
  private async wakeLead(
    projectId: string,
    previous: string | undefined,
    text: string,
    isCurrent: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    if (previous && this.sessions.get(previous))
      return this.sessions.deliver(previous, text, isCurrent, true);
    const record = this.projects.leadRecord(projectId);
    const opened = await this.sessions.open(
      {
        title: record.name,
        provider: record.lead.provider,
        ...(record.lead.modelId ? { modelId: record.lead.modelId } : {}),
        autonomy: 'high',
        cwd: record.cwd,
        project: { projectId, role: 'lead' },
      },
      async (session) => {
        if (!isCurrent()) throw new Error('This wake was withdrawn before the lead started.');
        await this.projects.bindLead(projectId, session.appSessionId, previous);
        return text;
      },
      isCurrent,
    );
    if (opened === null) return { status: 'busy', retryOn: 'capacity' };
    return opened?.receipt ?? { status: 'cancelled' };
  }

  private leadToolPort(projectId: string, session: { readonly id: string }): LeadToolPort {
    // These tools serve one runtime of the lead. Its first call runs on that
    // runtime, so a later call that finds another (closed, or reopened) is stale.
    let runtime: object | undefined;
    const isCurrent = () => {
      const record = this.projects.find(projectId);
      if (!record || record.archivedAt !== undefined || record.lead.appSessionId !== session.id)
        return false;
      const live = this.sessions.liveRuntime(session.id);
      runtime ??= live;
      return live !== undefined && live === runtime;
    };
    return {
      isCurrent,
      userMessages: () => this.wakes.get(projectId)?.messages ?? [],
      harness: (provider) => this.harness(provider),
      worker: (taskId, appSessionId) => this.worker(projectId, taskId, appSessionId),
      workerChanges: readWorktreeChanges,
      startWorker: (input, bind) => this.startWorker(projectId, input, bind, isCurrent),
      messageWorker: (appSessionId, message) =>
        this.messageWorker(appSessionId, message, isCurrent),
      answeredRequest: (appSessionId, requestId) =>
        this.answered.get(`${appSessionId}/${requestId}`),
      answerWorker: (appSessionId, requestId, answer) =>
        this.answerWorker(session.id, appSessionId, requestId, answer, isCurrent),
      interruptWorker: (appSessionId, mode) => this.interruptWorker(appSessionId, mode, isCurrent),
      // The waiting item is already saved on the record; the Project view shows it in step 5.
      showQuestion: () => undefined,
      updatesThisWake: () => this.wakes.get(projectId)?.posted ?? 0,
      postUpdate: (kind, text, taskId) => {
        const at = Date.now();
        const wake = this.wakes.get(projectId);
        if (wake) wake.posted += 1;
        const posted = this.updates.get(projectId) ?? [];
        posted.push({ kind, text, at, ...(taskId ? { taskId } : {}) });
        this.updates.set(projectId, posted);
        return at;
      },
    };
  }

  private async harness(provider: ProviderKind) {
    const status = (await this.sessions.catalog()).find((entry) => entry.provider === provider);
    // No usage reader is wired yet, so no harness reads as over its limit.
    const unavailable = { available: false as const, overLimit: false };
    if (status?.readiness !== 'ready') return unavailable;
    const models = status.models.map(({ id }) => id);
    const configured = status.defaultModelId;
    const defaultModel =
      configured && models.includes(configured)
        ? configured
        : (status.models.find((model) => model.isDefault)?.id ?? models.at(0));
    if (defaultModel === undefined) return unavailable;
    return { available: true as const, overLimit: false, models, defaultModel };
  }

  private worker(projectId: string, taskId: string, appSessionId?: string): Worker | undefined {
    const key = workspaceKey(projectId, taskId);
    const workspace = this.workspaces.get(key);
    if (!workspace) return undefined;
    const summary = appSessionId ? this.sessions.get(appSessionId) : undefined;
    const harness = summary?.provider ?? workspace.harness;
    const model = summary?.modelId ?? workspace.model;
    const ports = this.portRanges.get(key);
    if (!harness || !model) return undefined;
    const live = appSessionId !== undefined && this.sessions.isLive(appSessionId);
    let activity: Worker['activity'] = 'stopped';
    if (live) activity = summary?.streaming ? 'busy' : 'idle';
    return {
      harness,
      model,
      branch: workspace.branch,
      worktree: workspace.worktree,
      ...(ports ? { ports: portRangeEnv(ports).DROIDEX_PORT_RANGE } : {}),
      activity,
      pending: live ? this.pending(appSessionId) : [],
    };
  }

  private pending(appSessionId: string): Pending[] {
    const pending: Pending[] = [];
    const permission = this.sessions.pendingApproval(appSessionId);
    if (permission) {
      const detail = permission.detail.trim();
      pending.push({
        kind: 'permission',
        requestId: permission.requestId,
        summary: detail ? `${permission.title}: ${detail}` : permission.title,
        // Until the gate net (7.2) classifies requests, every readable one waits for the user.
        gate: detail ? { kind: 'unchecked', detail } : 'unreadable',
      });
    }
    for (const question of this.questions.get(appSessionId)?.values() ?? []) {
      // A form of several questions is the user's to fill in.
      if (question.questions.length !== 1) continue;
      const [asked] = question.questions;
      pending.push({
        kind: 'question',
        requestId: question.requestId,
        summary: asked.question,
        options: asked.options.map(({ label }) => label),
      });
    }
    return pending;
  }

  private async startWorker(
    projectId: string,
    input: StartInput,
    bind: Bind,
    isCurrent: () => boolean,
  ) {
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
    const record = this.projects.leadRecord(projectId);
    const key = workspaceKey(projectId, input.taskId);
    if (this.startingWorkers.has(key)) throw new Error(`${input.taskId} is still starting.`);
    const known = this.workspaces.get(key);
    if (input.restart && !known)
      throw new Error(`${input.taskId}'s worktree is gone, so it cannot be continued.`);
    let created: ThreadWorkspace | undefined;
    const alreadyReserved = this.portRanges.get(key) !== undefined;
    let started = false;
    this.startingWorkers.add(key);
    try {
      let workspace = known;
      if (!workspace) {
        created = await createThreadWorkspace({
          cwd: record.cwd,
          title: input.taskId,
          branch: branchStem(projectId, input.taskId),
        });
        workspace = { worktree: created.cwd, branch: created.branch };
      }
      if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
      const ports = this.portRanges.allocate(key, workspace.ports);
      const assignment = {
        worktree: workspace.worktree,
        branch: workspace.branch,
        ports,
      };
      const assigned = { ...workspace, harness: input.harness, model: input.model };
      this.workspaces.set(key, assigned);
      if (input.queue) {
        const queued = { ...assignment, ports: portRangeEnv(ports).DROIDEX_PORT_RANGE };
        await bind(queued);
        started = true;
        assigned.ports = ports;
        return queued;
      }
      const opened = await this.openWorker(projectId, input, assignment, bind, isCurrent);
      started = Boolean(opened);
      if (started) assigned.ports = ports;
      return opened;
    } finally {
      if (!started && !alreadyReserved) this.portRanges.release(key);
      if (!started && created) {
        this.workspaces.delete(key);
        await removeThreadWorkspace(record.cwd, created).catch((error: unknown) => {
          console.error(`Could not remove ${input.taskId}'s unused worktree:`, error);
        });
      }
      this.startingWorkers.delete(key);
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
    const extraEnv = portRangeEnv(ports);
    const assignment = { worktree, branch, ports: extraEnv.DROIDEX_PORT_RANGE };
    const opened = await this.sessions.open(
      {
        title: `${this.projects.leadRecord(projectId).name}: ${input.taskId}`,
        provider: input.harness,
        modelId: input.model,
        ...(input.effort ? { reasoningEffort: input.effort } : {}),
        ...(input.profile ? { droidProfile: input.profile } : {}),
        autonomy: 'medium',
        cwd: assignment.worktree,
        extraEnv,
        project: { projectId, role: 'worker', taskId: input.taskId },
      },
      async ({ appSessionId }) => {
        if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
        return workerPrompt(input.harness, await bind({ ...assignment, appSessionId }));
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
  ): Promise<'now' | 'next-turn'> {
    const worker = this.sessions.get(appSessionId);
    const prompt = workerPrompt(worker?.provider, message);
    if (worker?.streaming && (await this.sessions.steer(appSessionId, prompt, isCurrent, false)))
      return 'now';
    const receipt = await this.sessions.deliver(appSessionId, prompt, isCurrent);
    if (receipt.status === 'accepted') return 'next-turn';
    throw new Error(
      'error' in receipt
        ? receipt.error
        : 'The worker could not take the message now. Try again after its turn.',
    );
  }

  private async answerWorker(
    lead: string,
    appSessionId: string,
    requestId: string,
    answer: Answer,
    isCurrent: () => boolean,
  ): Promise<void> {
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was answered.');
    let landed: boolean;
    if ('decision' in answer) {
      landed = await this.manager.approveFor(lead, appSessionId, requestId, answer.decision, {
        projectLead: true,
      });
    } else {
      const asked = this.questions.get(appSessionId)?.get(requestId)?.questions[0];
      if (!asked) throw new Error('That question is no longer waiting.');
      const words = 'option' in answer ? answer.option : answer.text;
      landed = this.manager.answerQuestion(appSessionId, requestId, [
        { index: asked.index, question: asked.question, answer: words },
      ]);
      this.questions.get(appSessionId)?.delete(requestId);
    }
    if (!landed) throw new Error('That request was already answered.');
    this.noteAnswer(appSessionId, requestId, 'lead');
    if ('decision' in answer && answer.decision === 'deny' && answer.text)
      await this.messageWorker(appSessionId, `From the lead:\n\n${answer.text}`, isCurrent);
  }

  private async interruptWorker(
    appSessionId: string,
    mode: 'turn' | 'end',
    isCurrent: () => boolean,
  ): Promise<void> {
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was stopped.');
    try {
      await this.manager.handle({ type: 'session.interrupt', appSessionId });
    } catch (error) {
      // Closing ends the turn as well, so a refused Stop must not keep the worker open.
      if (mode === 'turn') throw error;
    }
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
  private startEvidence(task: ProjectTask): 'accepted' | 'refused' | 'unknown' {
    if (!task.workerAppSessionId) return 'refused';
    const summary = this.sessions.get(task.workerAppSessionId);
    return summary && (summary.tokensIn > 0 || summary.tokensOut > 0) ? 'accepted' : 'unknown';
  }

  /** Reads back the worktrees this Project's workers were given, from git, after a restart. */
  private async findWorkspaces(projectId: string): Promise<void> {
    const record = this.projects.find(projectId);
    if (!record) return;
    let listing = '';
    try {
      listing = await git(record.cwd, ['worktree', 'list', '--porcelain']);
    } catch {
      // A Project folder that is not a repository has no worker worktrees.
    }
    for (const entry of listing.split(/\n\n+/)) {
      const worktree = /^worktree (.+)$/m.exec(entry)?.[1];
      const branch = /^branch refs\/heads\/(.+)$/m.exec(entry)?.[1];
      if (!worktree || !branch) continue;
      for (const { id: taskId } of record.tasks) {
        const stem = `thread/${sanitizeSegment(branchStem(projectId, taskId))}`;
        if (branch === stem || new RegExp(`^${stem}-\\d+$`).test(branch))
          this.workspaces.set(workspaceKey(projectId, taskId), { worktree, branch });
      }
    }
    for (const task of record.tasks) {
      const brief = await this.projects.readBrief(projectId, task.id);
      const parsed = brief && parseBrief(brief.content, task.id);
      const ports = parsed?.ok ? parsePortRange(parsed.value.fields.ports) : undefined;
      if (!ports) continue;
      const key = workspaceKey(projectId, task.id);
      const workspace = this.workspaces.get(key);
      if (workspace) workspace.ports = ports;
      if (holdsPorts(task) && !this.portRanges.reserve(key, ports))
        console.warn(
          `Project ${projectId}: ${task.id}'s saved port range overlaps another worker's.`,
        );
    }
  }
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

function workspaceKey(projectId: string, taskId: string): string {
  return `${projectId}/${taskId}`;
}

function holdsPorts(task: ProjectTask): boolean {
  const state = task.resumeState ?? task.state;
  return state === 'working' || state === 'queued';
}

function workerPrompt(provider: ProviderKind | undefined, prompt: string): string {
  return provider === 'opencode' || provider === 'devin'
    ? `${PROJECT_WORKER_GUIDE}\n\n${prompt}`
    : prompt;
}

/** Names a worker's branch so a restart can find its worktree again. */
function branchStem(projectId: string, taskId: string): string {
  return `project-${projectId.slice(0, 8)}-${taskId}`;
}
