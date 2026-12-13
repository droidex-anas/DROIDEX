import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type {
  ProjectFileEntry,
  ProjectLead,
  ProjectPlan,
  ProjectTaskState,
  ProjectView,
  ProviderKind,
} from '@droidex/protocol';

import {
  editTeamLine,
  parsePlan,
  renderBrief,
  renderLead,
  type Brief,
  renderPlan,
  renderTeam,
  type Handoff,
} from './formats.js';
import { fileVersion, ProjectFolder } from './projectFolder.js';
import type { ApprovalGate } from './gateApproval.js';
import { ProjectStore } from './projectStore.js';
import type {
  LeadWake,
  ProjectCommandGrant,
  ProjectRecord,
  ProjectTask,
  ProjectWaiting,
  ProjectWake,
  PullRequestSeen,
  WakeRequest,
} from './types.js';

/** Lead wakes per goal before the lead waits for the user. */
export const WAKE_CAP = 10;
const STORED_WAKE_LIMIT = 5;
export const MAX_WAKE_MINUTES = 24 * 60;
export const WAKE_TOO_LATE =
  "Wakes can be at most 24 hours ahead. Set a later one when you're next woken.";
const INBOX_LIMIT = 100;
const WORKER_LIMIT = 3;
const COMMAND_GRANT_LIMIT = 8;

type WorkerAdmission = ReturnType<ReturnType<typeof workerSlots>['admission']>;
type Gate = Extract<ProjectWaiting, { kind: 'gate' }>;
type WorkerStep = Exclude<Gate['step'], { requestId: string }>;

const gateActions = {
  'merge-to-main': 'merge to main',
  deploy: 'deploy',
  delete: 'delete',
  spend: 'spend money',
  'send-outside': 'send a message outside the team',
  'change-goal': 'change the goal',
};

type BoundWorkerAdmission = WorkerAdmission & {
  brief: string;
  settle: (outcome: 'accepted' | 'refused' | 'unknown') => Promise<void>;
};

interface WorkerLaunch {
  appSessionId?: string;
  skipped?: ReadonlySet<string>;
  ports?: string;
  queuedLaunch?: ProjectTask['queuedLaunch'];
  brief: Brief;
  baseVersion?: string;
  planVersion: string;
  expectedTask: ProjectTask;
  checkCurrent: () => void;
}

export const projectHarnessNames: Record<ProviderKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  droid: 'Droid',
  opencode: 'OpenCode',
  devin: 'Devin',
};

interface WorkerEdit {
  task: ProjectTask;
  planVersion: string;
  checkCurrent: () => void;
}

interface HandoffEdit extends WorkerEdit {
  previous?: { content: string; version: string; updatedAt: number };
  content: string;
  status: Handoff['status'];
}

export interface NewProject {
  name: string;
  goal: string;
  cwd: string;
  lead: { provider: ProviderKind; modelId?: string };
}

/**
 * Owns the Project records and folders and is the only writer of either.
 * Changes run one at a time, so a file version check and the write after it
 * cannot interleave with another change.
 */
export class ProjectService {
  private changing: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(projectId: string) => void>();
  /** This process's worker starts by assignment; a pending start missing here was left by an earlier run. */
  private readonly starting = new Map<string, 'starting' | 'accepted' | 'refused'>();
  /** Wakes the lead was sent. One whose removal failed to save stays here, so it is never sent again. */
  private readonly sentWakes = new Set<string>();
  private readonly claimedWakeIds = new Map<string, Map<string, 'live' | 'retired'>>();
  private readonly deliveredAnswers = new Set<string>();
  private readonly gateStops = new WeakMap<ProjectTask, symbol>();
  private readonly gateDeliveries = new Map<Gate, AbortController>();

  private constructor(
    private readonly store: ProjectStore,
    private readonly folder: ProjectFolder,
    private records: ProjectRecord[],
    private readonly published: (projects: ProjectView[]) => void,
    private readonly now: () => number,
  ) {}

  /** `root` is `<profile>/projects`; `published` receives the list after every record change. */
  static async open(
    root: string,
    published: (projects: ProjectView[]) => void,
    now: () => number = () => Date.now(),
  ): Promise<ProjectService> {
    const store = new ProjectStore(join(root, 'records.json'));
    const records = await store.load();
    const service = new ProjectService(store, new ProjectFolder(root), records, published, now);
    await service.recoverHandoff();
    let changed = false;
    for (const record of records) {
      const inbox = record.inbox.filter((wake) => !wake.nativeRequest);
      changed ||= inbox.length !== record.inbox.length;
      record.inbox = inbox;
      // Provider callbacks, like their wakes, do not survive a process restart.
      const waiting = record.waiting.filter(
        (item) => item.kind !== 'gate' || !('requestId' in item.step),
      );
      const restored = reconcileWaiting({ ...record, waiting }, now());
      changed ||=
        restored.waiting.length !== record.waiting.length ||
        restored.tasks.some((task, i) => task !== record.tasks[i]);
      record.waiting = restored.waiting;
      record.tasks = restored.tasks;
      // PLAN.md may have committed just before a crash, ahead of records.json.
      try {
        const plan = await service.savedPlan(record.id);
        if (plan) {
          const tasks = reconcileTasks(record, plan);
          changed ||=
            tasks.length !== record.tasks.length ||
            tasks.some((task, i) => task !== record.tasks[i]);
          record.tasks = tasks;
        }
        const lead = renderLead(record, plan);
        if ((await service.folder.readIfPresent(record.id, 'LEAD.md'))?.content !== lead)
          await service.folder.put(record.id, 'LEAD.md', lead);
      } catch (error) {
        console.warn('Could not refresh Project from PLAN.md:', error);
      }
    }
    if (changed) await store.save(records);
    return service;
  }

  list(): ProjectView[] {
    return this.records.map(view);
  }

  /** The record as last saved; a change replaces it, so a held copy never changes under the reader. */
  find(projectId: string): Readonly<ProjectRecord> | undefined {
    return this.records.find((record) => record.id === projectId);
  }

  /** Calls `listener` with a Project's id after each saved change to it, including its creation and deletion. */
  onChange(listener: (projectId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hasSession(appSessionId: string): boolean {
    return this.records.some(
      (record) =>
        record.lead.appSessionId === appSessionId ||
        record.tasks.some((task) => task.workerAppSessionId === appSessionId),
    );
  }

  read(projectId: string): ProjectView {
    return view(this.record(projectId));
  }

  leadRecord(projectId: string): Readonly<ProjectRecord> {
    const record = this.find(projectId);
    if (!record) throw new Error('This Project was deleted. Nothing was changed.');
    if (record.archivedAt !== undefined)
      throw new Error('This Project was archived. Nothing was changed.');
    return record;
  }

  /**
   * Records the lead's session. `opened` is the lead the session was opened
   * for, so two starts cannot both bind and a harness the user changed in the
   * meantime is not bound.
   */
  bindLead(projectId: string, appSessionId: string, opened: ProjectLead): Promise<void> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const { lead } = record;
      if (
        lead.appSessionId !== opened.appSessionId ||
        lead.provider !== opened.provider ||
        lead.modelId !== opened.modelId
      )
        throw new Error("This Project's lead changed while its chat was starting.");
      await this.writeLeadAfter(
        await this.replace({ ...record, lead: { ...record.lead, appSessionId } }),
      );
    });
  }

  readPlan(projectId: string) {
    this.leadRecord(projectId);
    return this.folder.readIfPresent(projectId, 'PLAN.md');
  }

  /** PLAN.md as the Project view shows it: null before the lead's first plan. */
  async plan(projectId: string): Promise<ProjectPlan | null> {
    this.record(projectId);
    const file = await this.folder.readIfPresent(projectId, 'PLAN.md');
    if (!file) return null;
    const parsed = parsePlan(file.content);
    if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
    return parsed.value;
  }

  create(input: NewProject): Promise<ProjectView> {
    return this.change(async () => {
      const name = input.name.trim();
      if (!name) throw new Error('A Project needs a name.');
      if (!input.goal.trim()) throw new Error('A Project needs a goal.');
      if (!isAbsolute(input.cwd) || !(await isDirectory(input.cwd)))
        throw new Error(`${input.cwd} is not a folder on this computer.`);
      const time = this.now();
      const record: ProjectRecord = {
        id: randomUUID(),
        name,
        goal: input.goal,
        cwd: input.cwd,
        lead: input.lead,
        tasks: [],
        goalWakes: 0,
        wakes: [],
        inbox: [],
        waiting: [],
        createdAt: time,
        updatedAt: time,
      };
      try {
        await this.folder.put(
          record.id,
          'TEAM.md',
          renderTeam({ rules: [], decisions: [], routing: [] }),
        );
        await this.folder.put(record.id, 'LEAD.md', renderLead(record, undefined));
        await this.save([record, ...this.records], record.id);
      } catch (error) {
        await this.folder.remove(record.id);
        throw error;
      }
      return view(record);
    });
  }

  rename(projectId: string, name: string): Promise<ProjectView> {
    return this.change(async () => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('A Project needs a name.');
      const record = await this.replace({ ...this.record(projectId), name: trimmed });
      await this.writeLead(record);
      return view(record);
    });
  }

  /** A different harness or model leads from a new chat, opened on the lead's next wake. */
  setLead(projectId: string, lead: NewProject['lead']): Promise<ProjectView> {
    return this.change(async () => {
      const record = this.record(projectId);
      if (record.lead.provider === lead.provider && record.lead.modelId === lead.modelId)
        return view(record);
      return view(await this.writeLeadAfter(await this.replace({ ...record, lead })));
    });
  }

  archive(projectId: string, archived: boolean): Promise<ProjectView> {
    return this.change(async () => {
      const next = { ...this.record(projectId) };
      if (archived) {
        next.archivedAt = this.now();
        // An archived Project wakes no one.
        next.wakes = [];
        next.inbox = [];
        next.tasks = next.tasks.map((task) => {
          const { pendingQuestion, ...rest } = task;
          return pendingQuestion ? rest : task;
        });
        next.waiting = withoutCapItem(next);
      } else delete next.archivedAt;
      const saved = await this.replace(next);
      if (archived) this.claimedWakeIds.delete(projectId);
      return view(await this.writeLeadAfter(saved));
    });
  }

  /**
   * Removes the record and its folder. Its chats start as ordinary chats from
   * then on, but on every harness a chat keeps the tool set it started with,
   * so a worker chat stays out of the Chats list.
   */
  delete(projectId: string): Promise<void> {
    return this.change(async () => {
      this.record(projectId);
      await this.save(
        this.records.filter((record) => record.id !== projectId),
        projectId,
      );
      this.claimedWakeIds.delete(projectId);
      await this.folder.remove(projectId);
    });
  }

  files(projectId: string): Promise<ProjectFileEntry[]> {
    this.record(projectId);
    return this.change(() => this.folder.list(projectId));
  }

  readFile(projectId: string, path: string): Promise<{ content: string; version: string }> {
    this.record(projectId);
    return this.change(() => this.folder.read(projectId, path));
  }

  writeFile(
    projectId: string,
    path: string,
    content: string,
    baseVersion?: string,
  ): Promise<string> {
    return this.change(async () => {
      const record = this.record(projectId);
      if (path !== 'PLAN.md') return this.folder.write(projectId, path, content, baseVersion);
      const previous = await this.folder.readIfPresent(projectId, path);
      return (await this.writePlan(record, content, previous?.content, baseVersion)).version;
    });
  }

  updatePlan(
    projectId: string,
    baseVersion: string | undefined,
    checkCurrent: () => void,
    tasks: ProjectPlan['tasks'],
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const current = await this.readPlan(projectId);
      if (current && current.version !== baseVersion) {
        const reason = baseVersion
          ? `PLAN.md changed since version ${baseVersion.slice(0, 4)}… (the user edited it).`
          : 'PLAN.md already exists.';
        throw new Error(
          `${reason} Current plan below; apply your change to it.\n${current.content}\nVersion: ${current.version}`,
        );
      }
      checkCurrent();
      return this.writePlan(
        record,
        renderPlan({ goal: record.goal, tasks }),
        current?.content,
        baseVersion,
        checkCurrent,
      );
    });
  }

  private async writePlan(
    record: ProjectRecord,
    content: string,
    previous: string | undefined,
    baseVersion?: string,
    checkCurrent?: () => void,
  ) {
    const plan = parsePlan(content);
    if (!plan.ok) throw new Error(plan.problems.join('\n'));
    const oldPlan = previous === undefined ? undefined : parsePlan(previous);
    checkPlanEdits(record, plan.value, oldPlan?.ok ? oldPlan.value : undefined);
    const tasks = reconcileTasks(record, plan.value);
    const version = await this.folder.write(
      record.id,
      'PLAN.md',
      content,
      baseVersion,
      checkCurrent,
    );
    try {
      await this.replace({ ...record, tasks }, checkCurrent);
    } catch (error) {
      await this.folder.restore(record.id, 'PLAN.md', previous);
      throw error;
    }
    await this.writeLead(this.record(record.id), plan.value);
    return { version, tasks };
  }

  remember(
    projectId: string,
    section: 'rules' | 'decisions' | 'routing',
    text: string,
    replaces: string | undefined,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      this.leadRecord(projectId);
      const file = await this.folder.read(projectId, 'TEAM.md');
      const content = editTeamLine(file.content, section, text, replaces);
      if (content === file.content) return { section, changed: false, version: file.version };
      const version = await this.folder.write(
        projectId,
        'TEAM.md',
        content,
        file.version,
        checkCurrent,
      );
      return { section, changed: true, version };
    });
  }

  private async tasksAt(record: ProjectRecord, planVersion?: string) {
    const plan = await this.folder.read(record.id, 'PLAN.md');
    if (planVersion !== undefined && plan.version !== planVersion)
      throw new Error('PLAN.md changed. Check list_agents and try again.');
    const parsed = parsePlan(plan.content);
    if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
    return reconcileTasks(record, parsed.value);
  }

  admitWorker(
    projectId: string,
    taskId: string,
  ): Promise<WorkerAdmission | { state: 'already-working' }>;
  admitWorker(
    projectId: string,
    taskId: string,
    launch: WorkerLaunch,
  ): Promise<BoundWorkerAdmission>;
  admitWorker(
    projectId: string,
    taskId: string,
    launch?: WorkerLaunch,
  ): Promise<WorkerAdmission | BoundWorkerAdmission | { state: 'already-working' }> {
    return this.change(async () => {
      launch?.checkCurrent();
      const record = this.leadRecord(projectId);
      const tasks = launch ? await this.tasksAt(record, launch.planVersion) : record.tasks;
      const previous = tasks.find((task) => task.id === taskId);
      if (!previous) throw new Error(`${taskId} is not in this Project's plan.`);
      this.assertWorkerSettled(previous);
      const expected = launch?.expectedTask;
      if (
        expected &&
        (previous.id !== expected.id ||
          previous.state !== expected.state ||
          previous.assignmentId !== expected.assignmentId ||
          previous.workerAppSessionId !== expected.workerAppSessionId ||
          previous.queuedAt !== expected.queuedAt)
      )
        throw new Error('Worker availability changed. Try starting the task again.');
      if (holdsSlot(previous) && !launch) return { state: 'already-working' as const };
      const previousState = previous.state;
      if (
        previousState === 'working' ||
        previousState === 'waiting on you' ||
        previousState === 'done'
      )
        throw new Error(`${taskId} is not ready to start.`);

      const admission = workerSlots(tasks, launch?.skipped).admission(taskId);
      const bound = { ...previous, state: admission.state };
      if (admission.state === 'working') delete bound.queuedAt;
      else {
        // A pending promotion can roll back into its old place in the queue.
        bound.queuedAt ??= Math.max(
          this.now(),
          ...tasks.map(
            (known) => (known.queuedAt ?? known.pendingStart?.previous.queuedAt ?? 0) + 1,
          ),
        );
      }
      const next = { ...record, tasks: tasks.map((task) => (task === previous ? bound : task)) };
      if (!launch) {
        await this.writeLeadAfter(await this.replace(next));
        return admission;
      }

      const launchRecord = await this.bindWorker(
        next,
        { ...previous, state: previousState },
        bound,
        launch,
      );
      return { ...admission, ...launchRecord };
    });
  }

  private async bindWorker(
    record: ProjectRecord,
    previous: ProjectTask & { state: 'planned' | 'paused' | 'queued' },
    bound: ProjectTask,
    launch: WorkerLaunch,
  ) {
    const { id: projectId } = record;
    const { id: taskId } = previous;
    // The slot may have changed while the harness prepared the workspace.
    if ((bound.state === 'working') !== (launch.appSessionId !== undefined))
      throw new Error('Worker availability changed. Try starting the task again.');
    if (bound.state === 'queued' && previous.state === 'queued' && previous.queuedLaunch)
      throw new Error(`${taskId} is already queued.`);
    const assignmentId = randomUUID();
    bound.assignmentId = assignmentId;
    if (launch.ports !== undefined) bound.ports = launch.ports;
    if (bound.state === 'queued') bound.queuedLaunch = launch.queuedLaunch;
    else delete bound.queuedLaunch;
    if (launch.appSessionId !== undefined) bound.workerAppSessionId = launch.appSessionId;
    const path = `tasks/${taskId}/BRIEF.md`;
    const oldBrief = await this.folder.readIfPresent(projectId, path);
    if (oldBrief?.version !== launch.baseVersion)
      throw new Error(`${path} changed since you read it; read it again and redo the edit.`);
    const brief = renderBrief({
      ...launch.brief,
      fields: { ...launch.brief.fields, ports: bound.ports },
    });
    bound.pendingStart = {
      previous: {
        state: previous.state,
        assignmentId: previous.assignmentId,
        workerAppSessionId: previous.workerAppSessionId,
        queuedAt: previous.queuedAt,
        ports: previous.ports,
        queuedLaunch: previous.queuedLaunch,
      },
      previousBrief: oldBrief?.content,
      briefVersion: fileVersion(brief),
    };
    this.starting.set(assignmentId, 'starting');
    try {
      await this.replace(record, launch.checkCurrent);
    } catch (error) {
      this.starting.delete(assignmentId);
      throw error;
    }
    try {
      await this.folder.write(projectId, path, brief, launch.baseVersion, launch.checkCurrent);
    } catch (error) {
      this.starting.set(assignmentId, 'refused');
      await this.finishWorkerStart(this.record(projectId), bound, false);
      throw error;
    }

    // The harness must not finish a refused launch later or withdraw an accepted one.
    const settle = (outcome: 'accepted' | 'refused' | 'unknown') =>
      this.change(async () => {
        const latest = this.find(projectId);
        const task = latest?.tasks.find((entry) => entry.id === taskId);
        if (!latest || task?.assignmentId !== assignmentId || !task.pendingStart) {
          this.starting.delete(assignmentId);
          return;
        }
        if (outcome === 'unknown') {
          // Left unsettled, as a start an earlier run left open is.
          this.starting.delete(assignmentId);
          await this.holdUnsettledStart(latest, task, unsettledStartText(taskId));
          return;
        }
        const accepted = outcome === 'accepted' || this.starting.get(assignmentId) === 'accepted';
        this.starting.set(assignmentId, accepted ? 'accepted' : 'refused');
        await this.finishWorkerStart(latest, task, accepted);
      });
    return { brief, settle };
  }

  assertWorkerSettled(task: ProjectTask): void {
    if (task.pendingStart) throw new Error(`${task.id} is still starting.`);
  }

  /** A start running in this run must settle first; one nothing can confirm ends with its worker. */
  assertWorkerMayEnd(task: ProjectTask): void {
    if (!this.isInterruptedStart(task)) this.assertWorkerSettled(task);
  }

  retryWorkerStartSettlement(projectId: string, taskId: string, checkCurrent: () => void) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const task = record.tasks.find((entry) => entry.id === taskId);
      if (!task?.pendingStart) return;
      const status = task.assignmentId && this.starting.get(task.assignmentId);
      if (status === 'starting') this.assertWorkerSettled(task);
      if (!status)
        throw new Error(
          record.waiting.find((item) => item.id === startItemId(task))?.text ??
            interruptedStartText(task.id),
        );
      await this.finishWorkerStart(record, task, status === 'accepted');
    });
  }

  /** Whether the task's worker start was left unsettled by an earlier run of DROIDEX. */
  isInterruptedStart(task: ProjectTask): boolean {
    return task.pendingStart !== undefined && !this.starting.has(task.assignmentId ?? '');
  }

  /**
   * Settles the worker starts an earlier run left unconfirmed, from what the
   * runtime that ran them can prove. An unknown one keeps its binding, brief
   * and slot and waits on the user; nothing resumes or retries it.
   */
  reconcileStarts(
    evidence: (task: ProjectTask) => 'accepted' | 'refused' | 'unknown',
  ): Promise<void> {
    return this.change(async () => {
      for (const { id: projectId } of this.records) {
        for (const { id: taskId } of this.record(projectId).tasks) {
          const record = this.record(projectId);
          const task = record.tasks.find((entry) => entry.id === taskId);
          if (!task?.pendingStart || !this.isInterruptedStart(task)) continue;
          // Only a session this start opened is evidence. A queued start keeps
          // the last worker's, whose tokens say nothing about this brief.
          const found =
            task.workerAppSessionId === task.pendingStart.previous.workerAppSessionId
              ? 'refused'
              : evidence(task);
          if (found === 'unknown') {
            await this.holdUnsettledStart(record, task, interruptedStartText(task.id));
            continue;
          }
          const waiting = record.waiting.filter((item) => item.id !== startItemId(task));
          await this.finishWorkerStart({ ...record, waiting }, task, found === 'accepted');
        }
      }
    });
  }

  /** Keeps the start's binding, brief and slot, and asks the user to check the worker. */
  private async holdUnsettledStart(record: ProjectRecord, task: ProjectTask, text: string) {
    const id = startItemId(task);
    if (record.waiting.some((item) => item.id === id)) return;
    const item: ProjectWaiting = {
      id,
      kind: 'failure',
      taskId: task.id,
      text,
      options: [],
      createdAt: this.now(),
    };
    await this.writeLeadAfter(
      await this.replace({ ...record, waiting: [...record.waiting, item] }),
    );
  }

  private async finishWorkerStart(record: ProjectRecord, task: ProjectTask, admitted: boolean) {
    const settled = admitted ? { ...task } : await this.restoreWorkerStart(record.id, task);
    delete settled.pendingStart;
    await this.writeLeadAfter(
      await this.replace({
        ...record,
        tasks: record.tasks.map((entry) => (entry === task ? settled : entry)),
      }),
    );
    if (task.assignmentId) this.starting.delete(task.assignmentId);
  }

  private async restoreWorkerStart(projectId: string, task: ProjectTask): Promise<ProjectTask> {
    const { pendingStart, ...settled } = task;
    if (!pendingStart) return task;
    const { previous, previousBrief, briefVersion } = pendingStart;
    const path = `tasks/${task.id}/BRIEF.md`;
    // Restore the brief first; if the record save fails, retry still owns this attempt.
    if ((await this.folder.readIfPresent(projectId, path))?.version === briefVersion)
      await this.folder.restore(projectId, path, previousBrief);
    delete settled.workerAppSessionId;
    delete settled.assignmentId;
    delete settled.queuedAt;
    delete settled.ports;
    delete settled.queuedLaunch;
    if (previous.workerAppSessionId !== undefined)
      settled.workerAppSessionId = previous.workerAppSessionId;
    if (previous.assignmentId !== undefined) settled.assignmentId = previous.assignmentId;
    if (previous.queuedAt !== undefined) settled.queuedAt = previous.queuedAt;
    if (previous.ports !== undefined) settled.ports = previous.ports;
    if (previous.queuedLaunch) settled.queuedLaunch = previous.queuedLaunch;
    if (task.resumeState) settled.resumeState = previous.state;
    else settled.state = previous.state;
    return settled;
  }

  /** A readiness hint, not permission to start; admission rechecks the reservation. */
  readyQueuedWorkers(projectId: string, skipped?: ReadonlySet<string>): string[] {
    const record = this.find(projectId);
    if (!record || record.archivedAt !== undefined) return [];
    const { queued, free } = workerSlots(record.tasks, skipped);
    return queued
      .slice(0, free)
      .filter((id) => !record.tasks.some((task) => task.id === id && task.pendingStart));
  }

  /** Returns the queued tasks that now fit a slot, oldest first. */
  releaseWorker(
    projectId: string,
    taskId: string,
    state: Exclude<ProjectTaskState, 'queued' | 'working' | 'waiting on you'>,
    ended?: ProjectTask,
    checkCurrent?: () => void,
  ): Promise<string[]> {
    return this.change(async () => {
      checkCurrent?.();
      const record = ended ? this.find(projectId) : this.leadRecord(projectId);
      const task = record?.tasks.find((entry) => entry.id === taskId);
      if (
        ended &&
        (!task ||
          task.assignmentId !== ended.assignmentId ||
          task.workerAppSessionId !== ended.workerAppSessionId ||
          !holdsSlot(task))
      )
        return [];
      if (!record || !task) throw new Error(`${taskId} is not in this Project's plan.`);
      this.assertWorkerMayEnd(task);
      const released = { ...task };
      // A stopped worker settles a start nothing could confirm; it keeps its brief.
      delete released.pendingStart;
      delete released.pendingQuestion;
      delete released.queuedAt;
      delete released.queuedLaunch;
      if (task.resumeState) released.resumeState = state;
      else released.state = state;
      const tasks = record.tasks.map((entry) => (entry === task ? released : entry));
      const waiting = record.waiting.filter((item) => item.id !== startItemId(task));
      await this.writeLeadAfter(await this.replace({ ...record, tasks, waiting }, checkCurrent));
      return this.readyQueuedWorkers(projectId);
    });
  }

  recordPullRequest(
    projectId: string,
    taskId: string,
    planVersion: string,
    url: string,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const tasks = await this.tasksAt(record, planVersion);
      await this.replace(
        {
          ...record,
          tasks: tasks.map((task) =>
            task.id === taskId ? { ...task, pullRequestUrl: url } : task,
          ),
        },
        checkCurrent,
      );
    });
  }

  askQuestion(
    projectId: string,
    text: string,
    options: string[],
    taskId: string | undefined,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const open = record.waiting.filter((item) => item.kind === 'question');
      const same = open.find((item) => item.taskId === taskId && item.text === text);
      if (same) return { waitingId: same.id };
      if (open.length >= 5)
        throw new Error(
          '5 questions already wait on the user. Wait for answers before asking more.',
        );
      let tasks = record.tasks;
      if (taskId) {
        tasks = await this.tasksAt(record);
        if (!tasks.some((entry) => entry.id === taskId))
          throw new Error(`${taskId} is not in PLAN.md. Add it with update_plan first.`);
      }
      const item: ProjectWaiting = {
        id: randomUUID(),
        kind: 'question',
        taskId,
        text,
        options,
        createdAt: this.now(),
      };
      const next = await this.replace(
        { ...record, tasks, waiting: [...record.waiting, item] },
        checkCurrent,
      );
      await this.writeLead(next);
      return { waitingId: item.id, item };
    });
  }

  gateRequestGuard(task: ProjectTask) {
    const generation = this.gateStops.get(task);
    return () => {
      if (this.gateStops.get(task) !== generation)
        throw new Error('The worker was stopped. No step was requested.');
    };
  }

  interruptGateRequests(appSessionId: string) {
    for (const record of this.records)
      for (const task of record.tasks)
        if (task.workerAppSessionId === appSessionId) this.gateStops.set(task, Symbol());
  }

  requestGate(projectId: string, edit: WorkerEdit, step: WorkerStep) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      await this.checkWorkerEdit(projectId, edit);
      const { id: taskId, workerAppSessionId, assignmentId } = edit.task;
      if (!workerAppSessionId || !assignmentId) throw new Error('This worker is no longer active.');
      if (record.waiting.some((item) => item.kind === 'gate' && item.taskId === taskId))
        throw new Error('You already have a step waiting on the user.');
      const text = [
        `${taskId} wants to ${gateActions[step.kind]}: ${step.what}`,
        ...(step.command ? [`Command: ${step.command}`] : []),
        `Why: ${step.why}`,
      ].join('\n');
      return this.addGate(
        record,
        { taskId, appSessionId: workerAppSessionId, assignmentId, step, text },
        edit.checkCurrent,
      );
    });
  }

  openPromptGate(
    projectId: string,
    task: ProjectTask,
    requestId: string,
    gate: Exclude<ApprovalGate, 'none'>,
    summary: string,
  ) {
    return this.change(async () => {
      const record = this.find(projectId);
      const { id: taskId, workerAppSessionId: appSessionId, assignmentId } = task;
      const current = record?.tasks.find((entry) => entry.id === taskId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        !appSessionId ||
        !assignmentId ||
        current?.workerAppSessionId !== appSessionId ||
        current.assignmentId !== assignmentId ||
        !holdsSlot(current)
      )
        return;
      if (record.waiting.some((item) => item.kind === 'gate' && item.taskId === taskId)) return;
      const text =
        gate === 'unreadable'
          ? `${taskId} needs your approval. Review the harness request: ${summary}`
          : `${taskId} wants to ${gateActions[gate.kind]}: ${summary.includes(gate.detail) ? summary : gate.detail}`;
      await this.addGate(record, { taskId, appSessionId, assignmentId, step: { requestId }, text });
    });
  }

  private async addGate(
    record: ProjectRecord,
    gate: Pick<Gate, 'taskId' | 'appSessionId' | 'assignmentId' | 'step' | 'text'>,
    checkCurrent?: () => void,
  ) {
    const item: Gate = {
      ...gate,
      id: randomUUID(),
      kind: 'gate',
      options: ['Approve', 'Deny'],
      createdAt: this.now(),
    };
    await this.writeLead(
      await this.replace({ ...record, waiting: [...record.waiting, item] }, checkCurrent),
    );
    return item.id;
  }

  async answerGate(
    projectId: string,
    waitingId: string,
    decision: 'Approve' | 'Deny',
    deliver: (gate: Gate, decision: 'Approve' | 'Deny', signal: AbortSignal) => Promise<boolean>,
    deliveryWorktree?: (gate: Gate) => string | undefined,
  ) {
    const gate = this.leadRecord(projectId).waiting.find((item) => item.id === waitingId);
    if (gate?.kind !== 'gate' || this.gateDeliveries.has(gate))
      throw new Error('That step was already answered or cancelled.');
    // Stop must also withdraw an answer still queued behind another Project write.
    const delivery = new AbortController();
    this.gateDeliveries.set(gate, delivery);
    try {
      const { grant, evicted } = await this.change(async () => {
        const record = this.leadRecord(projectId);
        if (delivery.signal.aborted || !record.waiting.includes(gate))
          throw new Error('That step was already answered or cancelled.');
        const worktree = deliveryWorktree?.(gate);
        if (deliveryWorktree && !worktree)
          throw new Error('This Project worker is no longer active.');
        const waiting = record.waiting.filter((item) => item !== gate);
        const command = 'command' in gate.step ? gate.step.command : undefined;
        let approved: ProjectCommandGrant | undefined;
        if (command && decision === 'Approve') {
          if (!worktree) throw new Error('This Project worker has no worktree.');
          approved = {
            command,
            assignmentId: gate.assignmentId,
            worktree,
            expiresAt: this.now() + 30 * 60_000,
          };
        }
        let oldest: ProjectCommandGrant | undefined;
        const tasks = record.tasks.map((task) => {
          if (!command || task.id !== gate.taskId) return task;
          const grants = task.commandGrants ?? [];
          if (approved && grants.length === COMMAND_GRANT_LIMIT) oldest = grants[0];
          return {
            ...task,
            commandGrants: approved
              ? [...grants, approved]
              : grants.filter((entry) => entry.command !== command),
          };
        });
        const saved = await this.replace({ ...record, tasks, waiting });
        await this.writeLead(saved);
        const kept = saved.tasks.find((task) => task.id === gate.taskId)?.commandGrants;
        return { grant: approved, evicted: oldest && !kept?.includes(oldest) ? oldest : undefined };
      });
      // Delivery can itself request permission and need the Project writer to consume the grant.
      try {
        if (delivery.signal.aborted || !(await deliver(gate, decision, delivery.signal)))
          throw new Error('That request was already answered or cancelled.');
        return gate;
      } catch (error) {
        await this.change(async () => {
          const record = this.find(projectId);
          if (!record || delivery.signal.aborted || !ownsGate(record, gate)) return;
          if ('requestId' in gate.step && deliveryWorktree && !deliveryWorktree(gate)) return;
          const tasks = record.tasks.map((task) => {
            if (!grant || task.id !== gate.taskId) return task;
            const commandGrants = (task.commandGrants ?? []).filter((entry) => entry !== grant);
            // Reconciliation drops expired grants and keeps the newest eight.
            if (evicted) commandGrants.unshift(evicted);
            return { ...task, commandGrants };
          });
          const replaced = record.waiting.some(
            (item) => item.kind === 'gate' && item.taskId === gate.taskId,
          );
          const waiting = replaced ? record.waiting : [...record.waiting, gate];
          await this.writeLead(await this.replace({ ...record, tasks, waiting }));
        });
        throw error;
      }
    } finally {
      this.gateDeliveries.delete(gate);
    }
  }

  consumeCommandGrant(projectId: string, taskId: string, grant: ProjectCommandGrant) {
    return this.change(async () => {
      const record = this.find(projectId);
      const current = record?.tasks.find((entry) => entry.id === taskId);
      // Concurrent requests can both have seen the same grant before the first save.
      if (!record || !current?.commandGrants?.includes(grant)) return false;
      const commandGrants = current.commandGrants.filter((entry) => entry !== grant);
      const tasks = record.tasks.map((entry) =>
        entry === current ? { ...entry, commandGrants } : entry,
      );
      await this.replace({ ...record, tasks });
      return this.now() < grant.expiresAt;
    });
  }

  clearWorkerGates(appSessionId: string, scope: 'stop' | { requestId?: string }) {
    if (scope === 'stop') {
      this.interruptGateRequests(appSessionId);
      for (const [gate, delivery] of this.gateDeliveries)
        if (gate.appSessionId === appSessionId) delivery.abort();
    }
    return this.change(async () => {
      for (const record of this.records) {
        const waiting = record.waiting.filter(
          (item) =>
            item.kind !== 'gate' ||
            item.appSessionId !== appSessionId ||
            (scope !== 'stop' &&
              (!('requestId' in item.step) ||
                (scope.requestId !== undefined && item.step.requestId !== scope.requestId))),
        );
        const tasks = record.tasks.map((task) => {
          if (scope !== 'stop' || task.workerAppSessionId !== appSessionId || !task.commandGrants)
            return task;
          const stopped = { ...task };
          delete stopped.commandGrants;
          return stopped;
        });
        if (
          waiting.length !== record.waiting.length ||
          tasks.some((task, i) => task !== record.tasks[i])
        )
          await this.writeLead(await this.replace({ ...record, tasks, waiting }));
      }
    });
  }

  async briefVersion(projectId: string, taskId: string) {
    this.leadRecord(projectId);
    return (await this.folder.readIfPresent(projectId, `tasks/${taskId}/BRIEF.md`))?.version;
  }

  readBrief(projectId: string, taskId: string) {
    return this.change(() => this.folder.readIfPresent(projectId, `tasks/${taskId}/BRIEF.md`));
  }

  handoffTime(projectId: string, taskId: string) {
    return this.change(() => this.folder.modifiedAt(projectId, `tasks/${taskId}/HANDOFF.md`));
  }

  readHandoff(projectId: string, taskId: string) {
    return this.change(async () => {
      this.leadRecord(projectId);
      await this.recoverHandoff();
      const path = `tasks/${taskId}/HANDOFF.md`;
      const file = await this.folder.readIfPresent(projectId, path);
      if (!file) return undefined;
      const updatedAt = await this.folder.modifiedAt(projectId, path);
      return updatedAt === undefined ? undefined : { ...file, path, updatedAt };
    });
  }

  async readTeam(
    projectId: string,
    taskId: string,
    file: 'team' | 'plan' | 'brief' | 'notes' | 'all',
  ) {
    this.leadRecord(projectId);
    const paths: string[] = [];
    if (file === 'team' || file === 'all') paths.push('TEAM.md');
    if (file === 'plan' || file === 'all') paths.push('PLAN.md');
    if (file === 'brief' || file === 'all') paths.push(`tasks/${taskId}/BRIEF.md`);
    if (file === 'notes' || file === 'all') {
      const notes = await this.folder.notes(projectId);
      notes.sort((a, b) => b.updatedAt - a.updatedAt);
      paths.push(...notes.slice(0, 20).map(({ path }) => path));
    }
    const files = await Promise.all(
      paths.map(async (path) => {
        const entry = await this.folder.readIfPresent(projectId, path);
        return entry && { path, ...entry };
      }),
    );
    return files.filter((entry) => entry !== undefined);
  }

  writeNote(projectId: string, edit: WorkerEdit, slug: string, content: string) {
    return this.change(async () => {
      await this.checkWorkerEdit(projectId, edit);
      const notes = await this.folder.notes(projectId);
      let count = 0;
      for (const { path } of notes) {
        const note = await this.folder.read(projectId, path);
        if (note.content.startsWith(`by ${edit.task.id} (`) && ++count === 20)
          throw new Error(`${edit.task.id} has written 20 notes; put more detail in HANDOFF.md.`);
      }
      let path = `notes/${slug}.md`;
      for (let i = 2; notes.some((note) => note.path === path); i++) {
        const suffix = `-${String(i)}`;
        path = `notes/${slug.slice(0, 64 - suffix.length)}${suffix}.md`;
      }
      await this.folder.write(projectId, path, content, undefined, edit.checkCurrent);
      return { path };
    });
  }

  answerWorkerQuestion(
    projectId: string,
    task: ProjectTask,
    deliver: () => Promise<'now' | 'next-turn'>,
  ) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      if (!task.pendingQuestion || !record.tasks.includes(task))
        throw new Error(`${task.id}'s question changed. Check list_agents and try again.`);
      const { requestId } = task.pendingQuestion;
      const key = `${projectId}:${task.id}:${requestId}`;
      if (!this.deliveredAnswers.has(key)) {
        await deliver();
        this.deliveredAnswers.add(key);
      }
      const answered = { ...task };
      delete answered.pendingQuestion;
      await this.replace({
        ...record,
        tasks: record.tasks.map((t) => (t === task ? answered : t)),
        inbox: this.claimedWakeIds.get(projectId)?.has(requestId)
          ? record.inbox
          : record.inbox.filter((wake) => wake.id !== requestId),
      });
      this.deliveredAnswers.delete(key);
    });
  }

  private async checkWorkerEdit(projectId: string, edit: WorkerEdit) {
    edit.checkCurrent();
    if ((await this.readPlan(projectId))?.version !== edit.planVersion)
      throw new Error('PLAN.md changed. Read the plan and try again.');
  }

  askLead(
    projectId: string,
    edit: WorkerEdit,
    question: NonNullable<ProjectTask['pendingQuestion']>,
    message: string,
  ) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      await this.checkWorkerEdit(projectId, edit);
      const inbox = this.appendWake(record, {
        id: question.requestId,
        kind: 'report',
        text: message,
        at: question.createdAt,
      });
      const tasks = record.tasks.map((task) =>
        task === edit.task ? { ...task, pendingQuestion: question } : task,
      );
      await this.replace({ ...record, tasks, inbox }, edit.checkCurrent);
    });
  }

  notifyWorkerPrompt(
    projectId: string,
    taskId: string,
    appSessionId: string,
    { requestId, text, at }: { requestId: string; text: string; at: number },
  ): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      const task = record?.tasks.find((entry) => entry.id === taskId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        task?.workerAppSessionId !== appSessionId ||
        !holdsSlot(task) ||
        record.inbox.some(
          ({ nativeRequest }) =>
            nativeRequest?.appSessionId === appSessionId && nativeRequest.requestId === requestId,
        )
      )
        return;
      const inbox = this.appendWake(record, {
        id: randomUUID(),
        kind: 'report',
        text,
        at,
        nativeRequest: { appSessionId, requestId },
      });
      await this.replace({ ...record, inbox });
    });
  }

  clearWorkerPromptWake(appSessionId: string, requestId?: string): Promise<void> {
    const matches = ({ nativeRequest }: LeadWake) =>
      nativeRequest?.appSessionId === appSessionId &&
      (requestId === undefined || nativeRequest.requestId === requestId);
    const retireClaims = (record: ProjectRecord) => {
      const claimed = this.claimedWakeIds.get(record.id);
      if (!claimed) return;
      for (const wake of record.inbox)
        if (matches(wake) && claimed.has(wake.id)) claimed.set(wake.id, 'retired');
    };
    // Invalidate dispatch now, even if another save is holding up inbox cleanup.
    this.records.forEach(retireClaims);
    return this.change(async () => {
      for (const record of this.records) {
        retireClaims(record);
        const inbox = record.inbox.filter((wake) => !matches(wake) || this.sentWakes.has(wake.id));
        if (inbox.length !== record.inbox.length) await this.replace({ ...record, inbox });
      }
    });
  }

  report(projectId: string, edit: HandoffEdit, message?: string) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      await this.checkWorkerEdit(projectId, edit);
      const task = { ...edit.task };
      const next = { ...record, tasks: record.tasks.map((t) => (t === edit.task ? task : t)) };
      const sent = message !== undefined;
      const terminal = sent && (edit.status === 'done' || edit.status === 'stopped');
      if (sent) {
        const questionId = task.pendingQuestion?.requestId;
        if (terminal && questionId) next.inbox = record.inbox.filter(({ id }) => id !== questionId);
        next.inbox = this.appendWake(next, this.leadWake('report', message));
        task.lastReport = message
          .trim()
          .split(/\r\n?|\n/, 1)[0]
          .trim();
      }
      if (terminal) {
        const state = edit.status === 'done' ? 'done' : 'paused';
        if (task.resumeState) task.resumeState = state;
        else task.state = state;
        delete task.pendingQuestion;
      }
      const saved = await this.saveHandoff(next, task, edit);
      if (terminal) await this.writeLeadAfter(saved);
      return { sent, terminal };
    });
  }

  private async saveHandoff(next: ProjectRecord, task: ProjectTask, edit: HandoffEdit) {
    const { id } = next;
    const path = `tasks/${task.id}/HANDOFF.md`;
    await this.recoverHandoff();
    await this.store.saveHandoffUndo({
      projectId: id,
      taskId: task.id,
      priorReportAt: task.handoffUpdatedAt,
      version: fileVersion(edit.content),
      previous: edit.previous,
    });
    try {
      await this.folder.write(id, path, edit.content, edit.previous?.version, edit.checkCurrent);
    } catch (error) {
      await this.store.clearHandoffUndo();
      throw error;
    }
    let saved: ProjectRecord;
    try {
      const modifiedAt = await this.folder.modifiedAt(id, path);
      if (modifiedAt === undefined) throw new Error(`${path} disappeared. Try reporting again.`);
      // Distinguish two commits in the same millisecond during crash recovery.
      task.handoffUpdatedAt = Math.max(modifiedAt, (task.handoffUpdatedAt ?? 0) + 1);
      saved = await this.replace(next, edit.checkCurrent);
    } catch (error) {
      await this.recoverHandoff();
      throw error;
    }
    await this.store.clearHandoffUndo().catch((error: unknown) => {
      console.warn('Could not clear the Project handoff undo file:', error);
    });
    return saved;
  }

  private async recoverHandoff() {
    const undo = await this.store.loadHandoffUndo();
    if (!undo) return;
    const task = this.find(undo.projectId)?.tasks.find((t) => t.id === undo.taskId);
    if (task && task.handoffUpdatedAt === undo.priorReportAt) {
      const path = `tasks/${task.id}/HANDOFF.md`;
      const file = await this.folder.readIfPresent(undo.projectId, path);
      if (file?.version === undo.version)
        await this.folder.restore(
          undo.projectId,
          path,
          undo.previous?.content,
          undo.previous?.updatedAt,
        );
    }
    await this.store.clearHandoffUndo();
  }

  /** Stores a wake the lead set, replacing the one with its id or, for a pull request, its URL. */
  setWake(
    projectId: string,
    wake: WakeRequest & { id?: string },
    checkCurrent?: () => void,
    allowDue = false,
  ): Promise<ProjectWake> {
    return this.change(async () => {
      checkCurrent?.();
      const record = this.leadRecord(projectId);
      if (wake.kind === 'time' && wake.at > this.now() + MAX_WAKE_MINUTES * 60_000)
        throw new Error(WAKE_TOO_LATE);
      const replaces = (known: ProjectWake) =>
        known.id === wake.id ||
        (wake.kind === 'pull-request' && known.kind === 'pull-request' && known.url === wake.url);
      const prior = record.wakes.find(replaces);
      const kept = record.wakes.filter((known) => !replaces(known));
      if (kept.length >= STORED_WAKE_LIMIT)
        throw new Error('This Project already has 5 wakes set. They clear when they fire.');
      const stored = { ...wake, id: wake.id ?? prior?.id ?? randomUUID() };
      if (
        stored.kind === 'pull-request' &&
        prior?.kind === 'pull-request' &&
        prior.url === stored.url &&
        prior.seen
      )
        stored.seen ??= prior.seen;
      await this.writeLeadAfter(
        await this.replace({ ...record, wakes: [...kept, stored] }, () => {
          checkCurrent?.();
          if (stored.kind === 'time' && !allowDue && stored.at <= this.now())
            throw new Error('The wake must be in the future.');
        }),
      );
      return stored;
    });
  }

  /** Queues the user's message or a worker's report for the lead's next turn. */
  queueWake(projectId: string, wake: { kind: 'message' | 'report'; text: string }): Promise<void> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const inbox = this.appendWake(record, this.leadWake(wake.kind, wake.text));
      await this.replace({ ...record, inbox });
    });
  }

  private appendWake(record: ProjectRecord, wake: LeadWake) {
    if (!wake.text.trim()) throw new Error('A wake needs text.');
    // The user's own messages are never refused, even when held reports fill the inbox.
    if (wake.kind === 'report' && record.inbox.length >= INBOX_LIMIT)
      throw new Error(
        `The lead already has ${String(INBOX_LIMIT)} wakes waiting. Try again once it has read them.`,
      );
    return [...record.inbox, wake];
  }

  /** Moves the time wakes that are due into the inbox, oldest first. */
  fireDueWakes(projectId: string): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (!record || record.archivedAt !== undefined) return;
      const now = this.now();
      const due = record.wakes
        .filter((wake) => wake.kind === 'time' && wake.at <= now)
        .sort((a, b) => (a.kind === 'time' && b.kind === 'time' ? a.at - b.at : 0));
      if (!due.length) return;
      await this.fire(record, due, (wake) =>
        this.leadWake('time', wake.note.trim() || 'It set no note.'),
      );
    });
  }

  /** Moves a pull-request wake into the inbox with what changed. */
  firePullRequestWake(projectId: string, wakeId: string, url: string, text: string): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      const wake = record?.wakes.find((known) => known.id === wakeId);
      // The wake may have been replaced while the poll that found the change was running.
      if (!record || record.archivedAt !== undefined || wake?.kind !== 'pull-request') return;
      if (wake.url !== url) return;
      await this.fire(record, [wake], (fired) =>
        this.leadWake('pull-request', `${text}${fired.note ? ` (${fired.note})` : ''}`),
      );
    });
  }

  /** Remembers what a poll saw on a pull request, so the next poll can tell what changed. */
  notePullRequest(
    projectId: string,
    wakeId: string,
    url: string,
    seen: PullRequestSeen,
  ): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      const current = record?.wakes.find((wake) => wake.id === wakeId);
      if (!record || current?.kind !== 'pull-request' || current.url !== url) return;
      const wakes = record.wakes.map((wake) => (wake === current ? { ...current, seen } : wake));
      await this.replace({ ...record, wakes });
    });
  }

  /**
   * The wakes the lead should be woken with now: all of them, or only the
   * user's messages once the goal's cap is reached. Anything held back raises
   * the one "Waiting on you" item.
   */
  claimLeadWake(projectId: string): Promise<LeadWake[]> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (!record || record.archivedAt !== undefined) return [];
      const claimed = this.claimedWakeIds.get(projectId) ?? new Map<string, 'live' | 'retired'>();
      const inbox = record.inbox.filter(
        (wake) => !this.sentWakes.has(wake.id) && claimed.get(wake.id) !== 'retired',
      );
      const wakes =
        record.goalWakes < WAKE_CAP ? inbox : inbox.filter((wake) => wake.kind === 'message');
      const heldBack = inbox.length > wakes.length;
      if (heldBack && !record.waiting.some((item) => item.kind === 'wake-cap')) {
        // Each cap is its own item, so an answer to an earlier one cannot settle it.
        const item = {
          id: randomUUID(),
          kind: 'wake-cap' as const,
          text: `The lead has been woken ${String(WAKE_CAP)} times on this goal. Continue for ${String(WAKE_CAP)} more wakes, or stop?`,
          options: ['Continue', 'Stop'],
          createdAt: this.now(),
        };
        await this.writeLeadAfter(
          await this.replace({ ...record, waiting: [...record.waiting, item] }),
        );
      }
      if (wakes.length) {
        for (const wake of wakes) claimed.set(wake.id, 'live');
        this.claimedWakeIds.set(projectId, claimed);
      }
      return wakes;
    });
  }

  isLeadWakeCurrent(projectId: string, wakeId: string): boolean {
    return (
      this.claimedWakeIds.get(projectId)?.get(wakeId) === 'live' &&
      this.find(projectId)?.inbox.some(({ id }) => id === wakeId) === true
    );
  }

  /**
   * Wakes the lead took or may have taken leave the inbox and count once against the goal.
   * Retired wakes and wakes that were cleared meanwhile do not count.
   */
  settleLeadWake(projectId: string, wakeIds: readonly string[], sent = true): Promise<void> {
    const claimed = this.claimedWakeIds.get(projectId);
    if (sent) for (const id of wakeIds) if (claimed?.get(id) !== 'retired') this.sentWakes.add(id);
    return this.change(async () => {
      const record = this.find(projectId);
      if (record) {
        const wasSent = (id: string) => sent && this.sentWakes.has(id);
        const retired = (id: string) => claimed?.get(id) === 'retired';
        const delivered = record.inbox.some(
          ({ id }) => wakeIds.includes(id) && wasSent(id) && !retired(id),
        );
        const inbox = record.inbox.filter(
          ({ id }) => !wasSent(id) && !(wakeIds.includes(id) && retired(id)),
        );
        if (inbox.length !== record.inbox.length)
          await this.replace({ ...record, inbox, goalWakes: record.goalWakes + Number(delivered) });
        for (const { id } of record.inbox)
          if (wasSent(id) && this.sentWakes.delete(id)) claimed?.delete(id);
      }
      for (const id of wakeIds) {
        claimed?.delete(id);
        if (sent) this.sentWakes.delete(id);
      }
      if (claimed?.size === 0 && this.claimedWakeIds.get(projectId) === claimed)
        this.claimedWakeIds.delete(projectId);
    });
  }

  /** The user's "Continue" at the cap: ten more wakes, and what was held goes out. */
  continueGoal(projectId: string): Promise<void> {
    return this.change(() => this.continued(this.leadRecord(projectId)));
  }

  /** The user's "Stop" at the cap: held reports and every stored wake are dropped; the user's messages stay. */
  stopGoal(projectId: string): Promise<void> {
    return this.change(() => this.stopped(this.leadRecord(projectId)));
  }

  /**
   * The user's answer to a "Waiting on you" item. The wake cap takes Continue
   * or Stop; a question goes back to the lead in the user's words. A failure
   * stays until the lead settles it, so the answer only reaches the lead. A
   * gate is not answered here: ProjectRuntime.answerGate delivers it to the
   * worker that asked. Closing the item and queueing the answer are one save,
   * so neither is lost without the other.
   */
  answer(projectId: string, waitingId: string, answer: string): Promise<void> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      // Another window may have answered first; its answer stands.
      const item = record.waiting.find(({ id }) => id === waitingId);
      if (!item) throw new Error('That is no longer waiting on you.');
      if (item.kind === 'gate') throw new Error('A gate goes back to its worker, not the lead.');
      if (item.kind === 'wake-cap') {
        if (answer === 'Continue') return this.continued(record);
        if (answer === 'Stop') return this.stopped(record);
        throw new Error('Answer Continue or Stop.');
      }
      const text =
        item.kind === 'question'
          ? `You asked: ${item.text}\nThe user answered: ${answer}`
          : `About: ${item.text}\nThe user said: ${answer}`;
      // Saving reconciles the task, which resumes once nothing else holds it.
      const waiting =
        item.kind === 'question'
          ? record.waiting.filter((entry) => entry !== item)
          : record.waiting;
      const inbox = this.appendWake(record, this.leadWake('message', text));
      await this.writeLeadAfter(await this.replace({ ...record, waiting, inbox }));
    });
  }

  private async continued(record: ProjectRecord): Promise<void> {
    await this.writeLeadAfter(
      await this.replace({ ...record, goalWakes: 0, waiting: withoutCapItem(record) }),
    );
  }

  private async stopped(record: ProjectRecord): Promise<void> {
    const claimed = this.claimedWakeIds.get(record.id);
    const dropped = new Set(
      record.inbox
        .filter((wake) => wake.kind === 'report' && !claimed?.has(wake.id))
        .map((wake) => wake.id),
    );
    const tasks = record.tasks.map((task) => {
      const { pendingQuestion, ...rest } = task;
      return pendingQuestion && dropped.has(pendingQuestion.requestId) ? rest : task;
    });
    await this.writeLeadAfter(
      await this.replace({
        ...record,
        tasks,
        inbox: record.inbox.filter((wake) => wake.kind === 'message'),
        wakes: [],
        waiting: withoutCapItem(record),
      }),
    );
  }
  private leadWake(kind: LeadWake['kind'], text: string): LeadWake {
    return { id: randomUUID(), kind, text, at: this.now() };
  }

  private async fire(
    record: Readonly<ProjectRecord>,
    fired: readonly ProjectWake[],
    toLeadWake: (wake: ProjectWake) => LeadWake,
  ): Promise<void> {
    const ids = new Set(fired.map((wake) => wake.id));
    await this.writeLeadAfter(
      await this.replace({
        ...record,
        wakes: record.wakes.filter((wake) => !ids.has(wake.id)),
        inbox: [...record.inbox, ...fired.map(toLeadWake)],
      }),
    );
  }

  private writeLeadAfter(record: ProjectRecord): Promise<ProjectRecord> {
    return this.writeLead(record).then(() => record);
  }

  private change<T>(work: () => Promise<T>): Promise<T> {
    const result = this.changing.then(work);
    this.changing = result.catch(() => undefined);
    return result;
  }

  private record(projectId: string): ProjectRecord {
    const record = this.records.find((candidate) => candidate.id === projectId);
    if (!record) throw new Error('That Project no longer exists.');
    return record;
  }

  private async replace(record: ProjectRecord, checkCurrent?: () => void): Promise<ProjectRecord> {
    const updatedAt = this.now();
    const next = reconcileWaiting({ ...record, updatedAt }, updatedAt);
    await this.save(
      this.records.map((known) => (known.id === next.id ? next : known)),
      next.id,
      checkCurrent,
    );
    return next;
  }

  private async save(
    records: ProjectRecord[],
    changedId: string,
    checkCurrent?: () => void,
  ): Promise<void> {
    await this.store.save(records, checkCurrent);
    this.records = records;
    for (const [gate, delivery] of this.gateDeliveries)
      if (!records.some((record) => ownsGate(record, gate))) delivery.abort();
    try {
      this.published(this.list());
    } catch (error) {
      console.warn('Project saved but its snapshot could not be published:', error);
    }
    for (const listener of this.listeners) {
      try {
        listener(changedId);
      } catch (error) {
        console.warn('Project saved but its change listener failed:', error);
      }
    }
  }

  private async savedPlan(projectId: string) {
    const file = await this.folder.readIfPresent(projectId, 'PLAN.md');
    const plan = file && parsePlan(file.content);
    return plan?.ok ? plan.value : undefined;
  }

  private async writeLead(record: ProjectRecord, plan?: ProjectPlan): Promise<void> {
    try {
      const content = renderLead(record, plan ?? (await this.savedPlan(record.id)));
      await this.folder.put(record.id, 'LEAD.md', content);
    } catch (error) {
      console.warn('Project saved but LEAD.md could not be refreshed:', error);
    }
  }
}

const waitingOrder: Record<ProjectWaiting['kind'], number> = {
  gate: 0,
  failure: 1,
  question: 2,
  'wake-cap': 2,
};

function ownsGate(record: ProjectRecord, gate: Gate): boolean {
  const task = record.tasks.find((entry) => entry.id === gate.taskId);
  return (
    record.archivedAt === undefined &&
    task?.workerAppSessionId === gate.appSessionId &&
    task.assignmentId === gate.assignmentId &&
    holdsSlot(task)
  );
}

function reconcileWaiting(record: ProjectRecord, now: number): ProjectRecord {
  const waiting = record.waiting
    .filter((item) => item.kind !== 'gate' || ownsGate(record, item))
    .sort((a, b) => waitingOrder[a.kind] - waitingOrder[b.kind] || a.createdAt - b.createdAt);
  const tasks = record.tasks.map((task): ProjectTask => {
    if (task.commandGrants) {
      const grants =
        record.archivedAt === undefined && holdsSlot(task) && task.workerAppSessionId
          ? task.commandGrants
              .filter((grant) => grant.assignmentId === task.assignmentId && grant.expiresAt > now)
              .slice(-COMMAND_GRANT_LIMIT)
          : [];
      if (!grants.length || grants.length !== task.commandGrants.length) {
        task = { ...task };
        if (grants.length) task.commandGrants = grants;
        else delete task.commandGrants;
      }
    }
    const blocked = waiting.some((item) => item.taskId === task.id && item.kind !== 'failure');
    if (blocked && task.state !== 'waiting on you')
      return { ...task, state: 'waiting on you', resumeState: task.state };
    if (!blocked && task.resumeState) {
      const { resumeState, ...rest } = task;
      return { ...rest, state: resumeState };
    }
    return task;
  });
  return { ...record, tasks, waiting };
}

function interruptedStartText(taskId: string): string {
  return `DROIDEX stopped while ${taskId}'s worker was starting, so it cannot tell whether the worker began. Its worktree, brief and slot are kept, and it will not be resumed or started again until you check it.`;
}

export function unsettledStartText(taskId: string): string {
  return `${taskId}'s worker did not confirm its start, or could not be stopped after its start failed, so DROIDEX cannot tell whether it is running. Its worktree, brief and slot are kept, and it will not be resumed or started again until you check it.`;
}

function startItemId(task: ProjectTask): string {
  return `start-${task.assignmentId ?? task.id}`;
}

function withoutCapItem(record: Readonly<ProjectRecord>): ProjectRecord['waiting'] {
  return record.waiting.filter((item) => item.kind !== 'wake-cap');
}

function holdsSlot(task: ProjectTask): boolean {
  return (task.resumeState ?? task.state) === 'working';
}

export function workerSlots(tasks: readonly ProjectTask[], skipped?: ReadonlySet<string>) {
  const running = tasks.filter(holdsSlot).length;
  const free = Math.max(0, WORKER_LIMIT - running);
  const queued = tasks
    .filter((task) => task.state === 'queued' && task.queuedLaunch && !skipped?.has(task.id))
    .sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0))
    .map((task) => task.id);
  return {
    running,
    limit: WORKER_LIMIT,
    free,
    queued,
    admission(taskId: string) {
      const index = queued.indexOf(taskId);
      const position = (index < 0 ? queued.length : index) + 1;
      return position <= free
        ? { state: 'working' as const }
        : { state: 'queued' as const, position };
    },
  };
}

function reconcileTasks(record: ProjectRecord, plan: ProjectPlan): ProjectTask[] {
  for (const task of record.tasks) {
    if (plan.tasks.some((entry) => entry.id === task.id)) continue;
    if (task.state === 'waiting on you' || record.waiting.some((item) => item.taskId === task.id))
      throw new Error(`${task.id} is waiting on you, so it stays in the plan.`);
    if (holdsSlot(task))
      throw new Error(
        `${task.id} still has a worker. End it before taking the task out of the plan.`,
      );
    if (protectsTask(task))
      throw new Error(`${task.id} has a worker or is done, so it stays in the plan.`);
  }
  return plan.tasks.map(
    ({ id }) => record.tasks.find((task) => task.id === id) ?? { id, state: 'planned' },
  );
}

function protectsTask(task: ProjectTask): boolean {
  return (
    task.workerAppSessionId !== undefined ||
    task.assignmentId !== undefined ||
    (task.resumeState ?? task.state) !== 'planned'
  );
}

export function checkTaskOrder(
  tasks: readonly ProjectTask[],
  plan: ProjectPlan,
  spec: ProjectPlan['tasks'][number],
): void {
  const earlier = plan.tasks.find(
    (other) =>
      other.order < spec.order &&
      !tasks.some((task) => task.id === other.id && task.state === 'done'),
  );
  if (earlier)
    throw new Error(
      `${spec.id} has order ${String(spec.order)}, and ${earlier.id} (order ${String(earlier.order)}) is not done yet.`,
    );
}

function checkPlanEdits(
  record: ProjectRecord,
  plan: ProjectPlan,
  previous: ProjectPlan | undefined,
) {
  for (const task of record.tasks) {
    if (!protectsTask(task)) continue;
    const next = plan.tasks.find((entry) => entry.id === task.id);
    if (!next) continue;
    const old = previous?.tasks.find((entry) => entry.id === task.id);
    const state = task.resumeState ?? task.state;
    if (old && next.harness !== old.harness)
      throw new Error(
        `${task.id} has run on ${projectHarnessNames[old.harness]}. Changing its harness needs the user's tap: use move_task.`,
      );
    if (old && state === 'done' && next.doneWhen !== old.doneWhen)
      throw new Error(`${task.id} is done; its done-when stays as it was.`);
    if (state === 'queued' || task.pendingStart?.previous.state === 'queued')
      checkTaskOrder(record.tasks, plan, next);
  }
}

function view(record: ProjectRecord): ProjectView {
  return {
    id: record.id,
    name: record.name,
    goal: record.goal,
    cwd: record.cwd,
    lead: record.lead,
    tasks: record.tasks.map(({ id, state, workerAppSessionId, pullRequestUrl }) => ({
      id,
      state,
      ...(workerAppSessionId ? { workerAppSessionId } : {}),
      ...(pullRequestUrl ? { pullRequestUrl } : {}),
    })),
    // A gate's approver identity and step stay in the sidecar.
    waiting: record.waiting.map((item) => ({
      id: item.id,
      kind: item.kind,
      ...(item.taskId ? { taskId: item.taskId } : {}),
      text: item.text,
      options: item.options,
      ...(item.kind === 'gate' && 'requestId' in item.step
        ? { requestId: item.step.requestId }
        : {}),
      createdAt: item.createdAt,
    })),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.archivedAt === undefined ? {} : { archivedAt: record.archivedAt }),
  };
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );
}
