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
import { fileVersion, ProjectFolder, workerFolder } from './projectFolder.js';
import type { ApprovalGate } from './gateApproval.js';
import { ProjectStore } from './projectStore.js';
import { countChangedFiles } from './threadWorkspace.js';
import type {
  LeadWake,
  ProjectCommandGrant,
  ProjectRecord,
  ProjectRescue,
  ProjectTask,
  ProjectWorker,
  ProjectWaiting,
  ProjectWake,
  PullRequestSeen,
  WakeRequest,
} from './types.js';

/** Lead wakes per goal before the lead waits for the user. */
export const WAKE_CAP = 10;
/** How the first wake of a lead chat that takes over starts, which the chat reads as that (projectTranscript.tsx). */
export const NEW_LEAD = "You are the Project's lead now";
const STORED_WAKE_LIMIT = 5;
export const MAX_WAKE_MINUTES = 24 * 60;
export const WAKE_TOO_LATE =
  "Wakes can be at most 24 hours ahead. Set a later one when you're next woken.";
const INBOX_LIMIT = 100;
const WORKER_LIMIT = 3;
const COMMAND_GRANT_LIMIT = 8;

type WorkerAdmission = ReturnType<ReturnType<typeof workerSlots>['admission']>;
type Gate = Extract<ProjectWaiting, { kind: 'gate' }>;
type Failure = Extract<ProjectWaiting, { kind: 'failure' }>;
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
  workerId: string;
  title?: string;
  label: string;
  harness: ProviderKind;
  model: string;
  sharedWorktreeFrom?: string;
  worktree: string;
  branch: string;
  baseCommit?: string;
  removeUnstartedWorktree?: () => Promise<void>;
  closing?: (workerId: string) => boolean;
  queuedLaunch?: ProjectWorker['queuedLaunch'];
  brief: Brief;
  baseVersion?: string;
  planVersion: string;
  expectedWorker?: ProjectWorker;
  /** The user's move tap restarts the worker on another harness. */
  moved?: boolean;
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
  worker: ProjectWorker;
  taskId: string;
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

/** A worker that runs, or is about to run, in its checkout. */
function runsIn(worker: ProjectWorker): boolean {
  return (
    worker.pendingStart !== undefined ||
    ['queued', 'working', 'waiting on you'].includes(worker.resumeState ?? worker.state)
  );
}

/**
 * Another worker runs in this worker's checkout, or reported there after it.
 * PR feedback for the checkout is then that worker's, not this one's.
 */
export function supersededInCheckout(tasks: readonly ProjectTask[], worker: ProjectWorker) {
  return workersOf(tasks).some(
    (w) =>
      w !== worker &&
      w.worktree !== undefined &&
      w.worktree === worker.worktree &&
      (runsIn(w) || (w.reportedAt ?? 0) > (worker.reportedAt ?? 0)),
  );
}

/**
 * Owns the Project records and folders and is the only writer of either.
 * Changes run one at a time, so a file version check and the write after it
 * cannot interleave with another change.
 */
export class ProjectService {
  private changing: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(projectId: string) => void>();
  private readonly autoFixSlots = new Map<string, string>();
  /** This process's worker starts by assignment; a pending start missing here was left by an earlier run. */
  private readonly starting = new Map<
    string,
    { status: 'starting' | 'accepted' | 'refused'; removeUnstartedWorktree?: () => Promise<void> }
  >();
  /** Wakes the lead was sent. One whose removal failed to save stays here, so it is never sent again. */
  private readonly sentWakes = new Set<string>();
  private readonly claimedWakeIds = new Map<string, Map<string, 'live' | 'retired'>>();
  /** Each Project's last wakes a lead turn took, which go back to the inbox if that turn fails. */
  private readonly leadBatches = new Map<string, { lead?: string; wakes: LeadWake[] }>();
  private readonly deliveredAnswers = new Set<string>();
  private readonly gateStops = new WeakMap<ProjectWorker, symbol>();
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

  private view(record: ProjectRecord): ProjectView {
    return view(record, this.folder.folder(record.id));
  }

  list(): ProjectView[] {
    return this.records.map((record) => this.view(record));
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
    return this.projectForSession(appSessionId) !== undefined;
  }

  /** The Project whose lead, worker or rescue this session is; the Library files its work under it. */
  projectForSession(appSessionId: string): { id: string; title: string } | undefined {
    const record = this.records.find(
      (candidate) =>
        candidate.lead.appSessionId === appSessionId ||
        candidate.tasks.some((task) => task.rescue?.appSessionId === appSessionId) ||
        workersOf(candidate.tasks).some((task) => task.appSessionId === appSessionId),
    );
    return record && { id: record.id, title: record.name };
  }

  read(projectId: string): ProjectView {
    return this.view(this.record(projectId));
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
  bindLead(
    projectId: string,
    appSessionId: string,
    opened: ProjectLead,
    isCurrent?: () => boolean,
  ): Promise<void> {
    return this.change(async () => {
      const checkCurrent = () => {
        if (isCurrent && !isCurrent())
          throw new Error('This wake was withdrawn before the lead started.');
      };
      checkCurrent();
      const record = this.leadRecord(projectId);
      const { lead } = record;
      if (
        lead.appSessionId !== opened.appSessionId ||
        lead.provider !== opened.provider ||
        lead.modelId !== opened.modelId
      )
        throw new Error("This Project's lead changed while its chat was starting.");
      await this.writeLeadAfter(
        await this.replace(withLead(record, { ...record.lead, appSessionId }), checkCurrent),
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
      return this.view(record);
    });
  }

  rename(projectId: string, name: string): Promise<ProjectView> {
    return this.change(async () => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('A Project needs a name.');
      const record = await this.replace({ ...this.record(projectId), name: trimmed });
      await this.writeLead(record);
      return this.view(record);
    });
  }

  /**
   * A different harness or model leads from a new chat. One that takes over
   * from a lead's chat starts at once, below it in the Project's conversation.
   */
  setLead(projectId: string, lead: NewProject['lead']): Promise<ProjectView> {
    return this.change(async () => {
      const record = this.record(projectId);
      if (record.lead.provider === lead.provider && record.lead.modelId === lead.modelId)
        return this.view(record);
      let next = withLead(withoutLeadFailure(record), lead);
      if (record.lead.appSessionId && record.archivedAt === undefined)
        next = this.takenOver(
          next,
          `${NEW_LEAD}: the user moved the lead to you from another chat, which has stopped. Carry on from LEAD.md, TEAM.md and PLAN.md above.`,
        );
      return this.view(await this.writeLeadAfter(await this.replace(next)));
    });
  }

  /** The lead's chat moved to another model and stays the lead. */
  setLeadModel(projectId: string, appSessionId: string, modelId: string): Promise<ProjectView> {
    return this.change(async () => {
      const record = this.record(projectId);
      if (record.lead.appSessionId !== appSessionId)
        throw new Error("This Project's lead changed meanwhile. Pick the model again.");
      const lead = { ...record.lead, modelId };
      return this.view(
        await this.writeLeadAfter(await this.replace({ ...withoutLeadFailure(record), lead })),
      );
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
        next.tasks = mapWorkers(next.tasks, (task) => {
          const { pendingQuestion, ...rest } = task;
          return pendingQuestion ? rest : task;
        });
        next.waiting = withoutCapItem(next);
      } else delete next.archivedAt;
      const saved = await this.replace(next);
      if (archived) this.claimedWakeIds.delete(projectId);
      return this.view(await this.writeLeadAfter(saved));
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
      if (path !== 'PLAN.md') {
        const mirror = await this.taskFileMirror(record, path);
        if (!mirror) return this.folder.write(projectId, path, content, baseVersion);
        const previous = await this.folder.readIfPresent(projectId, path);
        const modifiedAt = previous && (await this.folder.modifiedAt(projectId, path));
        const version = await this.folder.write(projectId, path, content, baseVersion);
        try {
          await this.folder.write(projectId, mirror.path, content, mirror.version);
        } catch (error) {
          await this.folder.restore(projectId, path, previous?.content, modifiedAt);
          throw error;
        }
        return version;
      }
      const previous = await this.folder.readIfPresent(projectId, path);
      return (await this.writePlan(record, content, previous?.content, baseVersion)).version;
    });
  }

  private async taskFileMirror(record: ProjectRecord, path: string) {
    const match = /^tasks\/(T[1-9]\d*)\/(?:workers\/(W[1-9]\d*)\/)?((?:BRIEF|HANDOFF)\.md)$/.exec(
      path,
    );
    if (!match) return;
    const [, taskId, workerId, name] = match;
    const task = record.tasks.find((t) => t.id === taskId);
    const owner = name === 'BRIEF.md' ? task?.briefFrom : task?.handoffFrom;
    if (!owner || !task?.workers.some((w) => w.id === owner)) return;
    if (workerId && workerId !== owner) return;
    if (name === 'HANDOFF.md') await this.recoverHandoff();
    const mirror = workerId ? `tasks/${taskId}/${name}` : `${workerFolder(taskId, owner)}/${name}`;
    return { path: mirror, version: (await this.folder.readIfPresent(record.id, mirror))?.version };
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
    moving?: string,
  ) {
    const plan = parsePlan(content);
    if (!plan.ok) throw new Error(plan.problems.join('\n'));
    const oldPlan = previous === undefined ? undefined : parsePlan(previous);
    checkPlanEdits(record, plan.value, oldPlan?.ok ? oldPlan.value : undefined, moving);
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
    return (await this.planAt(record, planVersion)).tasks;
  }

  private async planAt(record: ProjectRecord, planVersion?: string) {
    const plan = await this.folder.read(record.id, 'PLAN.md');
    if (planVersion !== undefined && plan.version !== planVersion)
      throw new Error('PLAN.md changed. Check list_agents and try again.');
    const parsed = parsePlan(plan.content);
    if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
    return { plan: parsed.value, tasks: reconcileTasks(record, parsed.value) };
  }

  resolveTask(
    projectId: string,
    taskId: string,
    summary: string,
    planVersion: string,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const tasks = await this.tasksAt(record, planVersion);
      const task = tasks.find((t) => t.id === taskId);
      if (!task) throw new Error(`${taskId} is not in PLAN.md. Add it with update_plan first.`);
      if (task.state === 'done')
        throw new Error(`${taskId} is already done. Add a new task with update_plan to do more.`);
      if (record.waiting.some((item) => item.taskId === taskId))
        throw new Error(
          `${taskId} is waiting on you. Wait for the open item to be answered first.`,
        );
      const active = task.workers.find(
        (w) => w.state === 'working' || w.state === 'queued' || w.state === 'waiting on you',
      );
      if (active)
        throw new Error(
          `${taskId} still has active worker ${active.id} (${active.state}). Wait for it to report or end it with interrupt_agent first.`,
        );
      if (!task.workers.some((worker) => worker.started))
        throw new Error(
          `No worker has worked on ${taskId} yet. Delegate it with start_agent first.`,
        );
      const resolved: ProjectTask = {
        ...task,
        state: 'done',
        resolvedSummary: summary,
        resolvedAt: this.now(),
      };
      await this.writeLeadAfter(
        await this.replace(
          { ...record, tasks: tasks.map((t) => (t === task ? resolved : t)) },
          checkCurrent,
        ),
      );
      return { task: taskId, state: resolved.state, summary };
    });
  }

  admitWorker(
    projectId: string,
    taskId: string,
    launch: WorkerLaunch,
  ): Promise<BoundWorkerAdmission> {
    return this.change(async () => {
      launch.checkCurrent();
      const record = this.leadRecord(projectId);
      const { plan, tasks } = await this.planAt(record, launch.planVersion);
      const task = tasks.find((t) => t.id === taskId);
      const spec = plan.tasks.find((t) => t.id === taskId);
      if (!task || !spec || task.state === 'done' || task.pendingQuestion)
        throw new Error(`${taskId} is not ready to start.`);
      const {
        workerId,
        label,
        harness,
        model,
        sharedWorktreeFrom,
        worktree,
        branch,
        baseCommit,
        appSessionId,
        ports,
      } = launch;
      const previous = task.workers.find((w) => w.id === workerId);
      if (previous) this.assertWorkerSettled(previous);
      // Here, in the same change as the binding, so a concurrent move or start cannot slip past it.
      const others = tasks.map((t) =>
        t === task ? { ...t, workers: t.workers.filter((w) => w !== previous) } : t,
      );
      checkReview(others, plan, spec, { label, harness });
      if (previous !== launch.expectedWorker || (!previous && nextWorkerId(tasks) !== workerId))
        throw new Error('Worker availability changed. Try starting the task again.');
      if (previous) {
        if (previous.state !== 'paused' && previous.state !== 'queued')
          throw new Error(`${workerId} is not ready to start.`);
        if (
          (previous.harness !== harness && !launch.moved) ||
          previous.worktree !== worktree ||
          previous.branch !== branch
        )
          throw new Error(`${workerId} must restart on the same harness in its own worktree.`);
      }
      const workers = workersOf(tasks);
      if (
        appSessionId &&
        (appSessionId === record.lead.appSessionId ||
          workers.some((w) => w !== previous && w.appSessionId === appSessionId))
      )
        throw new Error(`${taskId} needs a worker session of its own.`);
      if (sharedWorktreeFrom) {
        const source = task.workers.find((w) => w.id === sharedWorktreeFrom);
        if (
          !source ||
          source.pendingStart ||
          source.worktree !== worktree ||
          source.branch !== branch ||
          !(await isDirectory(worktree))
        )
          throw new Error(
            `${sharedWorktreeFrom} has no available worktree on ${taskId}. Choose another worker.`,
          );
      } else if (!previous) {
        const other = workers.find((w) => w.worktree === worktree);
        if (other)
          throw new Error(
            `${other.id} already uses this worktree. Start ${taskId} in its own worktree.`,
          );
      }
      // A shared checkout is handed over, never worked in by two at once: they
      // would share one index and commit each other's half-done edits.
      const holder = workers.find(
        (w) =>
          w !== previous &&
          w.worktree === worktree &&
          (runsIn(w) ||
            (w.appSessionId !== undefined && this.autoFixSlots.has(w.appSessionId)) ||
            launch.closing?.(w.id)),
      );
      if (holder)
        throw new Error(
          `${holder.id} is still running in this checkout. Start ${workerId} once it has stopped.`,
        );
      const admission = this.workerSlots(projectId, tasks, launch.skipped).admission(workerId);
      if ((admission.state === 'working') !== (appSessionId !== undefined))
        throw new Error('Worker availability changed. Try starting the task again.');
      const bound: ProjectWorker = {
        ...previous,
        id: workerId,
        title: launch.title ?? previous?.title ?? spec.title,
        label,
        harness,
        modelId: model,
        worktree,
        branch,
        baseCommit,
        sharedWorktreeFrom,
        appSessionId: appSessionId ?? previous?.appSessionId,
        ports,
        state: admission.state,
      };
      if (admission.state === 'working') {
        delete bound.queuedAt;
        delete bound.queuedLaunch;
      } else {
        if (!launch.queuedLaunch || previous?.state === 'queued')
          throw new Error(`${workerId} is already queued.`);
        bound.queuedLaunch = launch.queuedLaunch;
        bound.queuedAt = workers.reduce(
          (at, w) => Math.max(at, (w.queuedAt ?? w.pendingStart?.previous?.queuedAt ?? 0) + 1),
          this.now(),
        );
      }
      const updated = {
        ...task,
        workers: previous
          ? task.workers.map((w) => (w === previous ? bound : w))
          : [...task.workers, bound],
      };
      const next = { ...record, tasks: tasks.map((t) => (t === task ? updated : t)) };
      return { ...admission, ...(await this.bindWorker(next, taskId, bound, launch)) };
    });
  }

  private async bindWorker(
    record: ProjectRecord,
    taskId: string,
    bound: ProjectWorker,
    launch: WorkerLaunch,
  ) {
    const { id: projectId } = record;
    const { id: workerId } = bound;
    const assignmentId = randomUUID();
    bound.assignmentId = assignmentId;
    const path = `${workerFolder(taskId, workerId)}/BRIEF.md`;
    const canonical = `tasks/${taskId}/BRIEF.md`;
    const oldBrief = await this.folder.readIfPresent(projectId, path);
    const latest = await this.folder.readIfPresent(projectId, canonical);
    if (oldBrief?.version !== launch.baseVersion)
      throw new Error(`${path} changed since you read it; read it again and redo the edit.`);
    const brief = renderBrief({
      ...launch.brief,
      fields: { ...launch.brief.fields, ports: bound.ports },
    });
    const previous = launch.expectedWorker;
    bound.pendingStart = {
      previous:
        previous && (previous.state === 'paused' || previous.state === 'queued')
          ? {
              state: previous.state,
              harness: previous.harness,
              assignmentId: previous.assignmentId,
              appSessionId: previous.appSessionId,
              modelId: previous.modelId,
              title: previous.title,
              queuedAt: previous.queuedAt,
              ports: previous.ports,
              queuedLaunch: previous.queuedLaunch,
            }
          : undefined,
      previousBrief: oldBrief?.content,
      previousCanonical: latest?.content,
      previousBriefFrom: record.tasks.find((t) => t.id === taskId)?.briefFrom,
      briefVersion: fileVersion(brief),
    };
    const cleanup = { removeUnstartedWorktree: launch.removeUnstartedWorktree };
    this.starting.set(assignmentId, { ...cleanup, status: 'starting' });
    try {
      await this.replace(
        {
          ...record,
          tasks: record.tasks.map((t) => (t.id === taskId ? { ...t, briefFrom: workerId } : t)),
        },
        launch.checkCurrent,
      );
    } catch (error) {
      this.starting.delete(assignmentId);
      throw error;
    }
    try {
      await this.folder.write(projectId, path, brief, launch.baseVersion, launch.checkCurrent);
      await this.folder.write(projectId, canonical, brief, latest?.version, launch.checkCurrent);
    } catch (error) {
      this.starting.set(assignmentId, { ...cleanup, status: 'refused' });
      await this.finishWorkerStart(this.record(projectId), taskId, bound, false);
      throw error;
    }
    const settle = (outcome: 'accepted' | 'refused' | 'unknown') =>
      this.change(async () => {
        const latest = this.find(projectId);
        const worker =
          latest && workersOf(latest.tasks).find((w) => w.assignmentId === assignmentId);
        if (!latest || !worker?.pendingStart) {
          this.starting.delete(assignmentId);
          return;
        }
        if (outcome === 'unknown') {
          this.starting.delete(assignmentId);
          await this.holdUnsettledStart(
            latest,
            taskId,
            worker,
            unsettledStartText(taskId, worker.id, worker.title),
          );
          return;
        }
        const accepted = outcome === 'accepted';
        this.starting.set(assignmentId, { ...cleanup, status: outcome });
        await this.finishWorkerStart(latest, taskId, worker, accepted);
      });
    return { brief, settle };
  }

  assertWorkerSettled(worker: ProjectWorker) {
    if (worker.pendingStart) throw new Error(`${worker.id} is still starting.`);
  }

  assertWorkerMayEnd(worker: ProjectWorker) {
    if (!this.isInterruptedStart(worker)) this.assertWorkerSettled(worker);
  }

  retryWorkerStartSettlement(
    projectId: string,
    taskId: string,
    workerId: string,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const worker = workersOf(record.tasks).find((w) => w.id === workerId);
      if (!worker?.pendingStart) return;
      const status = worker.assignmentId && this.starting.get(worker.assignmentId)?.status;
      if (status === 'starting') this.assertWorkerSettled(worker);
      if (!status)
        throw new Error(
          record.waiting.find((item) => item.id === startItemId(worker))?.text ??
            interruptedStartText(taskId, worker),
        );
      await this.finishWorkerStart(record, taskId, worker, status === 'accepted');
    });
  }

  isInterruptedStart(worker: ProjectWorker) {
    return worker.pendingStart !== undefined && !this.starting.has(worker.assignmentId ?? '');
  }

  reconcileStarts(evidence: (worker: ProjectWorker) => 'accepted' | 'refused' | 'unknown') {
    return this.change(async () => {
      for (const { id, tasks } of this.records) {
        for (const task of tasks)
          for (const worker of task.workers) {
            if (!worker.pendingStart || !this.isInterruptedStart(worker)) continue;
            const record = this.record(id);
            const found =
              worker.appSessionId === worker.pendingStart.previous?.appSessionId
                ? 'refused'
                : evidence(worker);
            if (found === 'unknown') {
              await this.holdUnsettledStart(
                record,
                task.id,
                worker,
                interruptedStartText(task.id, worker),
              );
              continue;
            }
            const waiting = record.waiting.filter((item) => item.id !== startItemId(worker));
            await this.finishWorkerStart(
              { ...record, waiting },
              task.id,
              worker,
              found === 'accepted',
            );
          }
      }
    });
  }

  private async holdUnsettledStart(
    record: ProjectRecord,
    taskId: string,
    worker: ProjectWorker,
    text: string,
  ) {
    const id = startItemId(worker);
    if (record.waiting.some((item) => item.id === id)) return;
    const item: ProjectWaiting = {
      id,
      kind: 'failure',
      taskId,
      workerId: worker.id,
      text,
      options: [],
      createdAt: this.now(),
    };
    await this.writeLeadAfter(
      await this.replace({ ...record, waiting: [...record.waiting, item] }),
    );
  }

  private async finishWorkerStart(
    record: ProjectRecord,
    taskId: string,
    worker: ProjectWorker,
    admitted: boolean,
  ) {
    const { pendingStart, ...settled } = worker;
    if (!pendingStart) return;
    const { previous, previousBrief, previousCanonical, previousBriefFrom, briefVersion } =
      pendingStart;
    if (admitted && holdsSlot(worker)) settled.started = true;
    let briefFromRestored = false;
    if (!admitted) {
      const restore = async (path: string, content?: string) => {
        if ((await this.folder.readIfPresent(record.id, path))?.version !== briefVersion)
          return false;
        await this.folder.restore(record.id, path, content);
        return true;
      };
      await restore(`${workerFolder(taskId, worker.id)}/BRIEF.md`, previousBrief);
      briefFromRestored = await restore(`tasks/${taskId}/BRIEF.md`, previousCanonical);
      if (previous) {
        delete settled.resumeState;
        delete settled.appSessionId;
        delete settled.assignmentId;
        delete settled.queuedAt;
        delete settled.ports;
        delete settled.queuedLaunch;
        delete settled.modelId;
        delete settled.title;
        Object.assign(settled, previous);
      }
    }
    const removed = !admitted && !previous;
    const tasks = record.tasks.map((t) => {
      if (t.id !== taskId) return t;
      const { briefFrom, ...rest } = t;
      const workers = t.workers.flatMap((w) => (w === worker ? (removed ? [] : [settled]) : [w]));
      const rolledBack = briefFrom === worker.id && (briefFromRestored || removed);
      const owner = rolledBack ? previousBriefFrom : briefFrom;
      return {
        ...rest,
        ...(owner && workers.some((w) => w.id === owner) && { briefFrom: owner }),
        workers,
      };
    });
    await this.writeLeadAfter(await this.replace({ ...record, tasks }));
    if (worker.assignmentId) {
      const attempt = this.starting.get(worker.assignmentId);
      this.starting.delete(worker.assignmentId);
      if (!admitted) await attempt?.removeUnstartedWorktree?.();
    }
  }

  workerSlots(projectId: string, tasks: readonly ProjectTask[], skipped?: ReadonlySet<string>) {
    const reserved = [...this.autoFixSlots.values()].filter((id) => id === projectId).length;
    return workerSlots(tasks, reserved, skipped);
  }

  reserveAutoFix(projectId: string, appSessionId: string, current: () => boolean) {
    // Serialize with admitWorker, including the gap between its slot check and durable bind.
    return this.change(() => {
      if (!current()) return 'cancelled' as const;
      const record = this.leadRecord(projectId);
      const worker = workersOf(record.tasks).find((w) => w.appSessionId === appSessionId);
      if (worker && supersededInCheckout(record.tasks, worker)) return 'cancelled' as const;
      if (this.autoFixSlots.has(appSessionId) || !this.workerSlots(projectId, record.tasks).free)
        return 'busy' as const;
      this.autoFixSlots.set(appSessionId, projectId);
      return () => this.autoFixSlots.delete(appSessionId);
    });
  }

  readyQueuedWorkers(projectId: string, skipped?: ReadonlySet<string>): string[] {
    const record = this.find(projectId);
    if (!record || record.archivedAt !== undefined) return [];
    const { queued, free } = this.workerSlots(projectId, record.tasks, skipped);
    return queued
      .slice(0, free)
      .filter((id) => !workersOf(record.tasks).some((w) => w.id === id && w.pendingStart));
  }

  releaseWorker(
    projectId: string,
    workerId: string,
    state: 'paused' | 'done' | 'stopped',
    ended?: ProjectWorker,
    checkCurrent?: () => void,
  ): Promise<string[]> {
    return this.change(async () => {
      checkCurrent?.();
      const record = ended ? this.find(projectId) : this.leadRecord(projectId);
      const worker = record && workersOf(record.tasks).find((w) => w.id === workerId);
      if (
        ended &&
        (!worker ||
          worker.assignmentId !== ended.assignmentId ||
          worker.appSessionId !== ended.appSessionId ||
          (!holdsSlot(worker) && worker.state !== 'queued'))
      )
        return [];
      if (!record || !worker) throw new Error(`${workerId} is not in this Project's plan.`);
      this.assertWorkerMayEnd(worker);
      const released = { ...worker, state };
      delete released.pendingStart;
      delete released.pendingQuestion;
      delete released.queuedAt;
      delete released.queuedLaunch;
      delete released.ports;
      delete released.resumeState;
      const tasks = mapWorkers(record.tasks, (w) => (w === worker ? released : w));
      const waiting = record.waiting.filter((item) => item.id !== startItemId(worker));
      const inbox = record.inbox.filter((wake) => wake.id !== worker.pendingQuestion?.requestId);
      await this.writeLeadAfter(
        await this.replace({ ...record, tasks, waiting, inbox }, checkCurrent),
      );
      return this.readyQueuedWorkers(projectId);
    });
  }

  recordPullRequest(
    projectId: string,
    worker: ProjectWorker,
    planVersion: string,
    url: string,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const tasks = await this.tasksAt(record, planVersion);
      if (!workersOf(tasks).includes(worker))
        throw new Error('The worker changed. Check list_agents and try again.');
      await this.replace(
        {
          ...record,
          tasks: mapWorkers(tasks, (w) => (w === worker ? { ...w, pullRequestUrl: url } : w)),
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

  gateRequestGuard(worker: ProjectWorker) {
    const generation = this.gateStops.get(worker);
    return () => {
      if (this.gateStops.get(worker) !== generation)
        throw new Error('The worker was stopped. No step was requested.');
    };
  }

  interruptGateRequests(appSessionId: string) {
    for (const record of this.records)
      for (const worker of workersOf(record.tasks))
        if (worker.appSessionId === appSessionId) this.gateStops.set(worker, Symbol());
  }

  requestGate(projectId: string, edit: WorkerEdit, step: WorkerStep) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      await this.checkWorkerEdit(projectId, edit);
      const { taskId } = edit;
      const { id: workerId, appSessionId, assignmentId } = edit.worker;
      if (!appSessionId || !assignmentId) throw new Error('This worker is no longer active.');
      if (record.waiting.some((item) => item.kind === 'gate' && item.workerId === workerId))
        throw new Error('You already have a step waiting on the user.');
      const workerName = edit.worker.title
        ? `${edit.worker.title} (${taskId}/${workerId})`
        : `${taskId}/${workerId}`;
      const text = [
        `${workerName} wants to ${gateActions[step.kind]}: ${step.what}`,
        ...(step.command ? [`Command: ${step.command}`] : []),
        `Why: ${step.why}`,
      ].join('\n');
      return this.addGate(
        record,
        { taskId, workerId, appSessionId, assignmentId, step, text },
        edit.checkCurrent,
      );
    });
  }

  openPromptGate(
    projectId: string,
    taskId: string,
    worker: ProjectWorker,
    requestId: string,
    gate: Exclude<ApprovalGate, 'none'>,
    summary: string,
  ) {
    return this.change(async () => {
      const record = this.find(projectId);
      const { id: workerId, appSessionId, assignmentId } = worker;
      const current = record && workersOf(record.tasks).find((entry) => entry.id === workerId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        !appSessionId ||
        !assignmentId ||
        current?.appSessionId !== appSessionId ||
        current.assignmentId !== assignmentId ||
        !(holdsSlot(current) || current.state === 'done')
      )
        return;
      if (record.waiting.some((item) => item.kind === 'gate' && item.workerId === workerId)) return;
      const workerName = current.title
        ? `${current.title} (${taskId}/${workerId})`
        : `${taskId}/${workerId}`;
      const text =
        gate === 'unreadable'
          ? `${workerName} needs your approval. Review the harness request: ${summary}`
          : `${workerName} wants to ${gateActions[gate.kind]}: ${summary.includes(gate.detail) ? summary : gate.detail}`;
      await this.addGate(record, {
        taskId,
        workerId,
        appSessionId,
        assignmentId,
        step: { requestId },
        text,
      });
    });
  }

  private async addGate(
    record: ProjectRecord,
    gate: Pick<Gate, 'taskId' | 'workerId' | 'appSessionId' | 'assignmentId' | 'step' | 'text'>,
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
        const tasks = mapWorkers(record.tasks, (worker) => {
          if (!command || worker.id !== gate.workerId) return worker;
          const grants = worker.commandGrants ?? [];
          if (approved && grants.length === COMMAND_GRANT_LIMIT) oldest = grants[0];
          return {
            ...worker,
            commandGrants: approved
              ? [...grants, approved]
              : grants.filter((entry) => entry.command !== command),
          };
        });
        const saved = await this.replace({ ...record, tasks, waiting });
        await this.writeLead(saved);
        const kept = workersOf(saved.tasks).find(
          (worker) => worker.id === gate.workerId,
        )?.commandGrants;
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
          const tasks = mapWorkers(record.tasks, (worker) => {
            if (!grant || worker.id !== gate.workerId) return worker;
            const commandGrants = (worker.commandGrants ?? []).filter((entry) => entry !== grant);
            // Reconciliation drops expired grants and keeps the newest eight.
            if (evicted) commandGrants.unshift(evicted);
            return { ...worker, commandGrants };
          });
          const replaced = record.waiting.some(
            (item) => item.kind === 'gate' && item.workerId === gate.workerId,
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

  consumeCommandGrant(projectId: string, workerId: string, grant: ProjectCommandGrant) {
    return this.change(async () => {
      const record = this.find(projectId);
      const current = record && workersOf(record.tasks).find((entry) => entry.id === workerId);
      // Concurrent requests can both have seen the same grant before the first save.
      if (!record || !current?.commandGrants?.includes(grant)) return false;
      const commandGrants = current.commandGrants.filter((entry) => entry !== grant);
      const tasks = mapWorkers(record.tasks, (entry) =>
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
        const tasks = mapWorkers(record.tasks, (worker) => {
          if (scope !== 'stop' || worker.appSessionId !== appSessionId || !worker.commandGrants)
            return worker;
          const stopped = { ...worker };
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

  async briefVersion(projectId: string, taskId: string, workerId: string) {
    this.leadRecord(projectId);
    return (
      await this.folder.readIfPresent(projectId, `${workerFolder(taskId, workerId)}/BRIEF.md`)
    )?.version;
  }

  readBrief(projectId: string, taskId: string, workerId: string) {
    return this.change(() =>
      this.folder.readIfPresent(projectId, `${workerFolder(taskId, workerId)}/BRIEF.md`),
    );
  }

  handoffTime(projectId: string, taskId: string, workerId: string) {
    return this.change(() =>
      this.folder.modifiedAt(projectId, `${workerFolder(taskId, workerId)}/HANDOFF.md`),
    );
  }

  readHandoff(projectId: string, taskId: string, workerId: string) {
    return this.change(async () => {
      this.leadRecord(projectId);
      await this.recoverHandoff();
      const path = `${workerFolder(taskId, workerId)}/HANDOFF.md`;
      const file = await this.folder.readIfPresent(projectId, path);
      if (!file) return undefined;
      const updatedAt = await this.folder.modifiedAt(projectId, path);
      return updatedAt === undefined ? undefined : { ...file, path, updatedAt };
    });
  }

  async readTeam(
    projectId: string,
    taskId: string,
    file: 'team' | 'plan' | 'brief' | 'handoff' | 'notes' | 'all',
    workerId?: string,
  ) {
    this.leadRecord(projectId);
    if (file === 'handoff' && workerId) {
      const handoff = await this.readHandoff(projectId, taskId, workerId);
      return handoff
        ? [{ path: handoff.path, content: handoff.content, version: handoff.version }]
        : [];
    }
    const paths: string[] = [];
    if (file === 'team' || file === 'all') paths.push('TEAM.md');
    if (file === 'plan' || file === 'all') paths.push('PLAN.md');
    if (workerId && (file === 'brief' || file === 'all'))
      paths.push(`${workerFolder(taskId, workerId)}/BRIEF.md`);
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
        if (note.content.startsWith(`by ${edit.taskId} (`) && ++count === 20)
          throw new Error(`${edit.taskId} has written 20 notes; put more detail in HANDOFF.md.`);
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

  answerWorkerQuestion(projectId: string, worker: ProjectWorker, deliver: () => Promise<unknown>) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      if (!worker.pendingQuestion || !workersOf(record.tasks).includes(worker))
        throw new Error(`${worker.id}'s question changed. Check list_agents and try again.`);
      const { requestId } = worker.pendingQuestion;
      const key = `${projectId}:${worker.id}:${requestId}`;
      if (!this.deliveredAnswers.has(key)) {
        await deliver();
        this.deliveredAnswers.add(key);
      }
      const answered = { ...worker };
      delete answered.pendingQuestion;
      await this.writeLeadAfter(
        await this.replace({
          ...record,
          tasks: mapWorkers(record.tasks, (t) => (t === worker ? answered : t)),
          inbox: this.claimedWakeIds.get(projectId)?.has(requestId)
            ? record.inbox
            : record.inbox.filter((wake) => wake.id !== requestId),
        }),
      );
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
    question: NonNullable<ProjectWorker['pendingQuestion']>,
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
      const tasks = mapWorkers(record.tasks, (worker) =>
        worker === edit.worker ? { ...worker, pendingQuestion: question } : worker,
      );
      await this.writeLeadAfter(await this.replace({ ...record, tasks, inbox }, edit.checkCurrent));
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
      const task = record?.tasks
        .find((entry) => entry.id === taskId)
        ?.workers.find((w) => w.appSessionId === appSessionId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        !task ||
        !(holdsSlot(task) || task.state === 'done') ||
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
      await this.writeLeadAfter(await this.replace({ ...record, inbox }));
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
        if (inbox.length !== record.inbox.length)
          await this.writeLeadAfter(await this.replace({ ...record, inbox }));
      }
    });
  }

  async report(projectId: string, edit: HandoffEdit, message?: string) {
    const terminal = edit.status === 'done' || edit.status === 'stopped';
    const report = message ?? (terminal ? `${edit.taskId} ${edit.status}` : undefined);
    // Counted before the save takes its turn, so a slow Git holds up no other write.
    const { worktree, baseCommit } = edit.worker;
    const changedFiles =
      report && worktree && baseCommit ? await countChangedFiles(worktree, baseCommit) : undefined;
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      edit.checkCurrent();
      await this.checkWorkerEdit(projectId, edit);
      const worker = { ...edit.worker };
      const next = {
        ...record,
        tasks: mapWorkers(record.tasks, (w) => (w === edit.worker ? worker : w)).map((t) =>
          t.id === edit.taskId ? { ...t, handoffFrom: worker.id } : t,
        ),
      };
      if (report) {
        const questionId = worker.pendingQuestion?.requestId;
        if (terminal && questionId) next.inbox = record.inbox.filter(({ id }) => id !== questionId);
        const wake = `${edit.taskId} (${worker.id}, ${worker.label}, ${projectHarnessNames[worker.harness]}) reported ${edit.status}: ${report}`;
        next.inbox = this.appendWake(next, this.leadWake('report', wake));
        worker.lastReport = report
          .trim()
          .split(/\r\n?|\n/, 1)[0]
          .trim();
        worker.reportedAt = Date.now();
        if (changedFiles === undefined) delete worker.changedFiles;
        else worker.changedFiles = changedFiles;
      }
      if (terminal) {
        worker.state = edit.status === 'done' ? 'done' : 'stopped';
        delete worker.resumeState;
        delete worker.pendingQuestion;
        delete worker.ports;
      }
      const saved = await this.saveHandoff(next, worker, edit);
      if (report) await this.writeLeadAfter(saved);
      return { sent: report !== undefined, terminal };
    });
  }

  private async saveHandoff(next: ProjectRecord, worker: ProjectWorker, edit: HandoffEdit) {
    const { id } = next;
    const { taskId } = edit;
    const path = `${workerFolder(taskId, worker.id)}/HANDOFF.md`;
    const canonical = `tasks/${taskId}/HANDOFF.md`;
    await this.recoverHandoff();
    const latest = await this.folder.readIfPresent(id, canonical);
    const modified = latest && (await this.folder.modifiedAt(id, canonical));
    await this.store.saveHandoffUndo({
      projectId: id,
      taskId,
      workerId: worker.id,
      priorReportAt: worker.handoffUpdatedAt,
      version: fileVersion(edit.content),
      previous: edit.previous,
      previousCanonical:
        latest && modified !== undefined
          ? { content: latest.content, updatedAt: modified }
          : undefined,
    });
    let saved: ProjectRecord;
    try {
      await this.folder.write(id, path, edit.content, edit.previous?.version, edit.checkCurrent);
      await this.folder.write(id, canonical, edit.content, latest?.version, edit.checkCurrent);
      const modifiedAt = await this.folder.modifiedAt(id, path);
      if (modifiedAt === undefined) throw new Error(`${path} disappeared. Try reporting again.`);
      // Distinguish two commits in the same millisecond during crash recovery.
      worker.handoffUpdatedAt = Math.max(modifiedAt, (worker.handoffUpdatedAt ?? 0) + 1);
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
    const { projectId, taskId, workerId } = undo;
    const worker = this.find(projectId)
      ?.tasks.find((t) => t.id === taskId)
      ?.workers.find((w) => w.id === workerId);
    if (worker && worker.handoffUpdatedAt === undo.priorReportAt) {
      const restore = async (path: string, previous: typeof undo.previous) => {
        const file = await this.folder.readIfPresent(projectId, path);
        if (file?.version === undo.version)
          await this.folder.restore(projectId, path, previous?.content, previous?.updatedAt);
      };
      await restore(`${workerFolder(taskId, workerId)}/HANDOFF.md`, undo.previous);
      await restore(`tasks/${taskId}/HANDOFF.md`, undo.previousCanonical);
    }
    await this.store.clearHandoffUndo();
  }

  /** The user's move tap: PLAN.md takes the task's new harness, which the lead cannot change itself. Returns the one it had. */
  setTaskHarness(
    projectId: string,
    taskId: string,
    harness: ProviderKind,
    checkCurrent: () => void,
  ): Promise<ProviderKind> {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const file = await this.readPlan(projectId);
      const parsed = file && parsePlan(file.content);
      if (!file || !parsed?.ok)
        throw new Error(`PLAN.md could not be read, so ${taskId} was not moved.`);
      const spec = parsed.value.tasks.find((t) => t.id === taskId);
      if (!spec) throw new Error(`${taskId} is no longer in PLAN.md.`);
      const tasks = parsed.value.tasks.map((t) => (t === spec ? { ...t, harness } : t));
      const content = renderPlan({ ...parsed.value, tasks });
      if (content !== file.content)
        await this.writePlan(record, content, file.content, file.version, checkCurrent, taskId);
      return spec.harness;
    });
  }

  beginRescue(projectId: string, taskId: string, rescue: ProjectRescue): Promise<void> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const task = record.tasks.find((t) => t.id === taskId);
      const worker = task?.workers.find((w) => w.id === rescue.workerId);
      if (
        !task ||
        worker?.appSessionId !== rescue.workerAppSessionId ||
        holdsSlot(worker) ||
        worker.state === 'queued'
      )
        throw new Error(`${rescue.workerId} on ${taskId} is no longer the stopped run to rescue.`);
      if (task.rescue) throw new Error(`A rescue for ${taskId} is already running.`);
      const tasks = record.tasks.map((t) => (t === task ? { ...t, rescue } : t));
      await this.replace({ ...record, tasks });
    });
  }

  /** Clears a rescue that ended without its report; returns it when it was still the task's. */
  endRescue(
    projectId: string,
    taskId: string,
    appSessionId: string,
  ): Promise<ProjectRescue | undefined> {
    return this.change(async () => {
      const record = this.find(projectId);
      const task = record?.tasks.find((t) => t.id === taskId);
      if (!record || task?.rescue?.appSessionId !== appSessionId) return undefined;
      const ended: ProjectTask = { ...task };
      delete ended.rescue;
      await this.replace({ ...record, tasks: record.tasks.map((t) => (t === task ? ended : t)) });
      return task.rescue;
    });
  }

  /** The rescue agent's HANDOFF.md replaces the stopped worker's and wakes the lead. */
  rescueReport(
    projectId: string,
    edit: HandoffEdit,
    rescuer: { appSessionId: string; harness: ProviderKind },
    message: string,
  ): Promise<ProjectRescue> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      await this.checkWorkerEdit(projectId, edit);
      const { taskId } = edit;
      const task = record.tasks.find((t) => t.id === taskId);
      const rescue = task?.rescue;
      if (
        !task ||
        rescue?.appSessionId !== rescuer.appSessionId ||
        edit.worker.appSessionId !== rescue.workerAppSessionId ||
        edit.worker.state !== 'paused'
      )
        throw new Error(`You are no longer the rescue agent on ${taskId}. Nothing was changed.`);
      const worker = { ...edit.worker };
      const rescued: ProjectTask = {
        ...task,
        handoffFrom: worker.id,
        workers: task.workers.map((w) => (w === edit.worker ? worker : w)),
      };
      delete rescued.rescue;
      const next = { ...record, tasks: record.tasks.map((t) => (t === task ? rescued : t)) };
      const wake = `${taskId}: the rescue agent (${projectHarnessNames[rescuer.harness]}) rewrote ${worker.id}'s HANDOFF.md from its transcript. ${message}`;
      next.inbox = this.appendWake(next, this.leadWake('report', wake));
      await this.writeLeadAfter(await this.saveHandoff(next, worker, edit));
      return rescue;
    });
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
      // A failure's reset wake is DROIDEX's, so it never crowds out the lead's own.
      const leadWakes = kept.filter((known) => known.kind !== 'time' || !known.resumes);
      if (!(wake.kind === 'time' && wake.resumes) && leadWakes.length >= STORED_WAKE_LIMIT)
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

  /** A working worker ended a turn without reaching the lead; the lead hears of it, unless the worker has since moved on. */
  wakeForSilentWorker(
    projectId: string,
    taskId: string,
    { appSessionId, assignmentId }: ProjectWorker,
    text: string,
    checkCurrent: () => void,
  ): Promise<void> {
    return this.change(async () => {
      checkCurrent();
      const record = this.find(projectId);
      const worker = record?.tasks
        .find((task) => task.id === taskId)
        ?.workers.find((w) => w.appSessionId === appSessionId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        !worker ||
        worker.assignmentId !== assignmentId ||
        worker.state !== 'working' ||
        worker.pendingQuestion ||
        record.waiting.some((item) => item.workerId === worker.id)
      )
        return;
      const inbox = this.appendWake(record, this.leadWake('report', text));
      await this.writeLeadAfter(await this.replace({ ...record, inbox }, checkCurrent));
    });
  }

  /** Queues the user's message or a worker's report for the lead's next turn. */
  queueWake(projectId: string, wake: { kind: 'message' | 'report'; text: string }): Promise<void> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const inbox = this.appendWake(record, this.leadWake(wake.kind, wake.text));
      await this.writeLeadAfter(await this.replace({ ...record, inbox }));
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

  /** Moves the time wakes that are due into the inbox, oldest first; returns the chats their resets continue. */
  fireDueWakes(projectId: string): Promise<string[]> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (!record || record.archivedAt !== undefined) return [];
      const now = this.now();
      const due = record.wakes
        .filter((wake) => wake.kind === 'time' && wake.at <= now)
        .sort((a, b) => (a.kind === 'time' && b.kind === 'time' ? a.at - b.at : 0));
      if (!due.length) return [];
      const resumed = due.flatMap((wake) =>
        wake.kind === 'time' && wake.resumes ? [wake.resumes] : [],
      );
      const held = record.heldLead;
      await this.fire(
        held && resumed.includes(held) ? withoutHeldLead(record) : record,
        due,
        (wake) => this.leadWake('time', wake.note.trim() || 'It set no note.'),
      );
      return resumed;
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
      if (record.heldLead !== undefined && record.heldLead === record.lead.appSessionId) return [];
      const wakes =
        record.goalWakes < WAKE_CAP ? inbox : inbox.filter((wake) => wake.kind === 'message');
      const heldBack = inbox.length > wakes.length;
      if (heldBack) await this.showWakeCap(record);
      if (wakes.length) {
        for (const wake of wakes) claimed.set(wake.id, 'live');
        this.claimedWakeIds.set(projectId, claimed);
      }
      return wakes;
    });
  }

  admitAutoFix(projectId: string, id: string, current: () => boolean): Promise<boolean> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        record.lead.appSessionId !== id ||
        !current() ||
        record.heldLead === id ||
        record.inbox.length
      )
        return false;
      if (record.goalWakes < WAKE_CAP) return true;
      await this.showWakeCap(record);
      return false;
    });
  }

  recordLeadTurn(projectId: string, id: string): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (record?.lead.appSessionId !== id || record.archivedAt !== undefined) return;
      const next = await this.writeLeadAfter(
        await this.replace({ ...record, goalWakes: record.goalWakes + 1 }),
      );
      if (
        next.goalWakes >= WAKE_CAP &&
        next.inbox.some((wake) => wake.kind !== 'message' && !this.sentWakes.has(wake.id))
      )
        await this.showWakeCap(next);
    });
  }
  private async showWakeCap(record: ProjectRecord) {
    if (!record.waiting.some((item) => item.kind === 'wake-cap')) {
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
        // A lead that failed before this was saved never read them.
        const held = record.heldLead !== undefined && record.heldLead === record.lead.appSessionId;
        const wasSent = (id: string) => sent && !held && this.sentWakes.has(id);
        const retired = (id: string) => claimed?.get(id) === 'retired';
        const taken = record.inbox.filter(
          ({ id }) => wakeIds.includes(id) && wasSent(id) && !retired(id),
        );
        const delivered = taken.length > 0;
        const inbox = record.inbox.filter(
          ({ id }) => !wasSent(id) && !(wakeIds.includes(id) && retired(id)),
        );
        if (delivered)
          this.leadBatches.set(projectId, { lead: record.lead.appSessionId, wakes: taken });
        if (inbox.length !== record.inbox.length) {
          const saved = await this.replace({
            ...record,
            inbox,
            goalWakes: record.goalWakes + Number(delivered),
          });
          await this.writeLeadAfter(saved);
        }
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
   * The user's answer to a "Waiting on you" item, in their own words unless
   * it is the wake cap's Continue or Stop. The words reach the lead and close
   * the item, except on a failure without choices, which stays until the
   * lead settles it. Words at the wake cap continue the goal, and words on
   * the lead's own failure let it carry on in its chat. A gate is not
   * answered here: ProjectRuntime.answerGate delivers it to the worker that
   * asked. Closing the item and queueing the answer are one save, so neither
   * is lost without the other.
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
      }
      const text =
        item.kind === 'question'
          ? `You asked: ${item.text}\nThe user answered: ${answer}`
          : `About: ${item.text}\nThe user said: ${answer}`;
      // Saving reconciles the task, which resumes once nothing else holds it.
      const stays = item.kind === 'failure' && !item.choices;
      const answered = {
        ...record,
        waiting: stays ? record.waiting : record.waiting.filter((entry) => entry !== item),
        inbox: this.appendWake(record, this.leadWake('message', text)),
        goalWakes: item.kind === 'wake-cap' ? 0 : record.goalWakes,
      };
      const leadFailure = item.kind === 'failure' && item.taskId === undefined;
      await this.writeLeadAfter(
        await this.replace(leadFailure ? withoutHeldLead(answered) : answered),
      );
    });
  }

  /**
   * Holds the failed lead's wakes, with those its failed turn took put back,
   * until it is restarted, answers a turn, or its reset wake fires.
   */
  holdLead(projectId: string, appSessionId: string): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (record?.lead.appSessionId !== appSessionId || record.heldLead === appSessionId) return;
      const batch = this.leadBatches.get(projectId);
      this.leadBatches.delete(projectId);
      const lost =
        batch?.lead === appSessionId
          ? batch.wakes.filter((wake) => !record.inbox.some(({ id }) => id === wake.id))
          : [];
      await this.writeLeadAfter(
        await this.replace({
          ...record,
          heldLead: appSessionId,
          inbox: [...lost, ...record.inbox],
        }),
      );
    });
  }

  /** The lead's turn ended without failing: what it took was read, and a hold on it is over. */
  leadAnswered(projectId: string, appSessionId: string): Promise<void> {
    // Queued behind any settlement of this turn's wakes, so that batch cannot outlive the turn.
    return this.change(async () => {
      if (this.leadBatches.get(projectId)?.lead === appSessionId)
        this.leadBatches.delete(projectId);
      const record = this.find(projectId);
      if (record?.heldLead === appSessionId) await this.replace(withoutHeldLead(record));
    });
  }

  /** Raises a failure item for the task's worker, or the lead's without a task, replacing the one before it. */
  offerFailure(
    projectId: string,
    offer: Omit<Extract<ProjectWaiting, { kind: 'failure' }>, 'id' | 'kind' | 'createdAt'>,
    checkCurrent?: () => void,
  ): Promise<string> {
    return this.change(async () => {
      checkCurrent?.();
      const record = this.leadRecord(projectId);
      // A fresh id, so a tap on the item it replaces cannot carry out this one.
      const id = randomUUID();
      const prior = record.waiting.find(
        (item) =>
          item.kind === 'failure' &&
          item.taskId === offer.taskId &&
          item.workerId === offer.workerId,
      );
      const item: ProjectWaiting = {
        ...offer,
        id,
        kind: 'failure',
        createdAt: prior?.createdAt ?? this.now(),
      };
      const waiting = [...record.waiting.filter((entry) => entry !== prior), item];
      await this.writeLeadAfter(await this.replace({ ...record, waiting }, checkCurrent));
      return id;
    });
  }

  /** Clears an item the user settled with a tap; false when another tap settled it first. */
  settleWaiting(projectId: string, waitingId: string): Promise<boolean> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      if (!record.waiting.some((item) => item.id === waitingId)) return false;
      const waiting = record.waiting.filter((item) => item.id !== waitingId);
      await this.writeLeadAfter(await this.replace({ ...record, waiting }));
      return true;
    });
  }

  /**
   * The user's restart tap: a new lead chat takes over, with the inbox the
   * failed one left and a wake that tells it why, so it starts even when no
   * report is waiting.
   */
  restartLead(
    projectId: string,
    waitingId: string,
    lead: NewProject['lead'],
    reason: string,
  ): Promise<void> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      if (!record.waiting.some((item) => item.id === waitingId))
        throw new Error('That is no longer waiting on you.');
      const waiting = record.waiting.filter((item) => item.id !== waitingId);
      await this.writeLeadAfter(
        await this.replace(
          this.takenOver({ ...withLead(withoutHeldLead(record), lead), waiting }, reason),
        ),
      );
    });
  }

  private async continued(record: ProjectRecord): Promise<void> {
    await this.writeLeadAfter(
      await this.replace({ ...record, goalWakes: 0, waiting: withoutCapItem(record) }),
    );
  }

  onGoalStop?: (id: string) => Promise<void>;

  private async stopped(record: ProjectRecord): Promise<void> {
    if (record.lead.appSessionId) await this.onGoalStop?.(record.lead.appSessionId);
    const claimed = this.claimedWakeIds.get(record.id);
    const dropped = new Set(
      record.inbox
        .filter((wake) => wake.kind === 'report' && !claimed?.has(wake.id))
        .map((wake) => wake.id),
    );
    const tasks = mapWorkers(record.tasks, (worker) => {
      const { pendingQuestion, ...rest } = worker;
      return pendingQuestion && dropped.has(pendingQuestion.requestId) ? rest : worker;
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

  /** A lead that takes over hears why at once: past the inbox limit, and past the wake cap for that one wake. */
  private takenOver(record: ProjectRecord, why: string): ProjectRecord {
    return {
      ...record,
      inbox: [...record.inbox, this.leadWake('report', why)],
      goalWakes: Math.min(record.goalWakes, WAKE_CAP - 1),
    };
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

  private change<T>(work: () => T | Promise<T>): Promise<T> {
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
  'wake-cap': 3,
};

export function workersOf(tasks: readonly ProjectTask[]) {
  return tasks.flatMap((task) => task.workers);
}

export function nextWorkerId(tasks: readonly ProjectTask[]) {
  const last = workersOf(tasks).reduce((max, w) => Math.max(max, Number(w.id.slice(1))), 0);
  return `W${String(last + 1)}`;
}

function mapWorkers(tasks: ProjectTask[], edit: (worker: ProjectWorker) => ProjectWorker) {
  return tasks.map((task) => {
    const workers = task.workers.map(edit);
    return workers.some((worker, i) => worker !== task.workers[i]) ? { ...task, workers } : task;
  });
}

function ownsGate(record: ProjectRecord, gate: Gate): boolean {
  const worker = record.tasks
    .find((t) => t.id === gate.taskId)
    ?.workers.find((w) => w.id === gate.workerId);
  return (
    record.archivedAt === undefined &&
    worker?.appSessionId === gate.appSessionId &&
    worker.assignmentId === gate.assignmentId &&
    (holdsSlot(worker) || (worker.state === 'done' && 'requestId' in gate.step))
  );
}

// A worker's failure asks about one stopped run. It goes once that run no
// longer holds the task: the worker ran again, a later worker is on the task,
// or the task is done. A start still settling has taken nothing yet.
function failureStands(record: ProjectRecord, item: Failure): boolean {
  if (item.workerId === undefined) return true;
  const task = record.tasks.find((t) => t.id === item.taskId);
  const run = task?.workers.find((w) => w.id === item.workerId);
  if (!task || !run) return false;
  if (run.pendingStart) return true;
  if (task.state === 'done' || run.state !== 'paused') return false;
  if (item.workerAppSessionId !== undefined && run.appSessionId !== item.workerAppSessionId)
    return false;
  return !task.workers
    .slice(task.workers.indexOf(run) + 1)
    .some((w) => !w.pendingStart && w.state !== 'done' && w.state !== 'stopped');
}

function taskState(task: ProjectTask, blocked: boolean): ProjectTaskState {
  if (task.state === 'done') return 'done';
  if (blocked) return 'waiting on you';
  if (!task.workers.length) return 'planned';
  if (task.workers.some((w) => w.state === 'working' || w.state === 'done')) return 'working';
  if (task.workers.some((w) => w.state === 'queued')) return 'queued';
  return 'paused';
}

function reconcileWaiting(record: ProjectRecord, now: number): ProjectRecord {
  const waiting = record.waiting
    .filter((item) => item.kind !== 'gate' || ownsGate(record, item))
    .filter((item) => item.kind !== 'failure' || failureStands(record, item))
    .sort((a, b) => waitingOrder[a.kind] - waitingOrder[b.kind] || a.createdAt - b.createdAt);
  const updated = mapWorkers(record.tasks, (worker) => {
    if (worker.commandGrants) {
      const grants =
        record.archivedAt === undefined && holdsSlot(worker) && worker.appSessionId
          ? worker.commandGrants
              .filter(
                (grant) => grant.assignmentId === worker.assignmentId && grant.expiresAt > now,
              )
              .slice(-COMMAND_GRANT_LIMIT)
          : [];
      if (!grants.length || grants.length !== worker.commandGrants.length) {
        worker = { ...worker };
        if (grants.length) worker.commandGrants = grants;
        else delete worker.commandGrants;
      }
    }
    const gated = waiting.some((item) => item.kind === 'gate' && item.workerId === worker.id);
    if (gated && worker.state === 'working')
      return { ...worker, state: 'waiting on you', resumeState: 'working' };
    if (!gated && worker.resumeState) {
      const { resumeState, ...rest } = worker;
      return { ...rest, state: resumeState };
    }
    return worker;
  });
  const tasks = updated.map((task) => {
    const items = waiting.filter((item) => item.taskId === task.id);
    const state = taskState(task, items.length > 0);
    const pendingQuestion = items.find((item) => item.kind === 'question')?.id;
    if (task.state === state && task.pendingQuestion === pendingQuestion) return task;
    const next = { ...task, state };
    if (pendingQuestion) next.pendingQuestion = pendingQuestion;
    else delete next.pendingQuestion;
    return next;
  });
  return { ...record, tasks, waiting };
}

/** One failure item per task, and one for the lead. */
function withoutHeldLead(record: Readonly<ProjectRecord>): ProjectRecord {
  const released = { ...record };
  delete released.heldLead;
  return released;
}

// A failed lead the user moves on from, as a restart would: its hold, its
// failure item (the one without a task) and a reset it waits for go.
function withoutLeadFailure(record: ProjectRecord): ProjectRecord {
  const held = record.heldLead;
  if (held === undefined || held !== record.lead.appSessionId) return record;
  return {
    ...withoutHeldLead(record),
    waiting: record.waiting.filter((item) => item.kind !== 'failure' || item.taskId !== undefined),
    wakes: record.wakes.filter((wake) => wake.kind !== 'time' || wake.resumes !== held),
  };
}

// A replaced lead that had a chat stays on the record, so the Project's conversation keeps its words.
function withLead(record: ProjectRecord, lead: ProjectLead): ProjectRecord {
  const { appSessionId } = record.lead;
  if (!appSessionId || appSessionId === lead.appSessionId) return { ...record, lead };
  const previous = { ...record.lead, appSessionId };
  return { ...record, lead, earlierLeads: [...(record.earlierLeads ?? []), previous] };
}

function interruptedStartText(taskId: string, { id, title }: ProjectWorker): string {
  const workerName = title ? `${title} (${taskId}/${id})` : `${taskId}'s worker ${id}`;
  return `DROIDEX stopped while ${workerName} was starting, so it cannot tell whether the worker began. Its worktree, brief and slot are kept, and it will not be resumed or started again until you check it.`;
}

export function unsettledStartText(taskId: string, workerId: string, title?: string): string {
  const workerName = title ? `${title} (${taskId}/${workerId})` : `${taskId}'s worker ${workerId}`;
  return `${workerName} did not confirm its start, or could not be stopped after its start failed, so DROIDEX cannot tell whether it is running. Its worktree, brief and slot are kept, and it will not be resumed or started again until you check it.`;
}

function startItemId(task: ProjectWorker): string {
  return `start-${task.assignmentId ?? task.id}`;
}

function withoutCapItem(record: Readonly<ProjectRecord>): ProjectRecord['waiting'] {
  return record.waiting.filter((item) => item.kind !== 'wake-cap');
}

function holdsSlot(task: ProjectWorker): boolean {
  return (task.resumeState ?? task.state) === 'working';
}

function workerSlots(
  tasks: readonly ProjectTask[],
  reserved: number,
  skipped?: ReadonlySet<string>,
) {
  const running = workersOf(tasks).filter(holdsSlot).length + reserved;
  const free = Math.max(0, WORKER_LIMIT - running);
  const queued = workersOf(tasks.filter((t) => !t.pendingQuestion))
    .filter((task) => task.state === 'queued' && task.queuedLaunch && !skipped?.has(task.id))
    .sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0))
    .map((task) => task.id);
  return {
    running,
    limit: WORKER_LIMIT,
    free,
    queued,
    admission(workerId: string) {
      const index = queued.indexOf(workerId);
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
    if (task.workers.some(holdsSlot))
      throw new Error(`${task.id} still has a worker, so it stays in the plan.`);
    if (protectsTask(task))
      throw new Error(`${task.id} has a worker or is done, so it stays in the plan.`);
  }
  return plan.tasks.map(({ id, title }) => {
    const task = record.tasks.find((task) => task.id === id);
    if (!task) return { id, title, state: 'planned', workers: [] };
    return task.title === title ? task : { ...task, title };
  });
}

function protectsTask(task: ProjectTask) {
  return task.workers.length > 0 || task.state === 'done';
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

export function checkReview(...args: Parameters<typeof reviewConflict>) {
  const conflict = reviewConflict(...args);
  if (conflict) throw new Error(conflict);
}

/** Why the candidate may not work on this task's harness: it would review its own build, or build what it reviews. */
export function reviewConflict(
  tasks: readonly ProjectTask[],
  plan: ProjectPlan,
  spec: ProjectPlan['tasks'][number],
  candidate: Pick<ProjectWorker, 'label' | 'harness'>,
): string | undefined {
  const isReviewer = (worker: Pick<ProjectWorker, 'label'>, task: ProjectPlan['tasks'][number]) =>
    worker.label.toLowerCase() === 'reviewer' || task.reviews !== undefined;
  const isBuilder = (worker: Pick<ProjectWorker, 'label'>, task: ProjectPlan['tasks'][number]) => {
    const role = worker.label.toLowerCase();
    return !isReviewer(worker, task) && role !== 'tester' && role !== 'qa';
  };
  const reviewer = isReviewer(candidate, spec);
  const builder = isBuilder(candidate, spec);
  for (const other of plan.tasks) {
    const workers = tasks.find((t) => t.id === other.id)?.workers ?? [];
    if (other.id === spec.id) {
      if (
        workers.some(
          (w) =>
            w.harness === candidate.harness &&
            ((reviewer && isBuilder(w, spec)) || (builder && isReviewer(w, spec))),
        )
      )
        return `${spec.id} needs different harnesses for builder and reviewer. Choose another harness.`;
    } else if ((reviewer && other.id === spec.reviews) || (builder && other.reviews === spec.id)) {
      if (
        other.harness === candidate.harness ||
        workers.some(
          (w) =>
            w.harness === candidate.harness &&
            (reviewer ? isBuilder(w, other) : isReviewer(w, other)),
        )
      )
        return `${spec.id} and ${other.id} need different harnesses for review. Choose another harness.`;
    }
  }
}

/** `moving` is the task whose harness the user's move tap changes. */
function checkPlanEdits(
  record: ProjectRecord,
  plan: ProjectPlan,
  previous: ProjectPlan | undefined,
  moving?: string,
) {
  for (const task of record.tasks) {
    if (!protectsTask(task)) continue;
    const next = plan.tasks.find((entry) => entry.id === task.id);
    if (!next) continue;
    const old = previous?.tasks.find((entry) => entry.id === task.id);
    for (const worker of task.workers) checkReview(record.tasks, plan, next, worker);
    const state = task.state;
    if (old && next.harness !== old.harness && task.id !== moving)
      throw new Error(
        `${task.id} has run on ${projectHarnessNames[old.harness]}. Changing its harness needs the user's tap: use move_task.`,
      );
    if (old && state === 'done' && next.doneWhen !== old.doneWhen)
      throw new Error(`${task.id} is done; its done-when stays as it was.`);
    if (
      !task.workers.some((w) => w.started) &&
      task.workers.some((w) => w.state === 'queued' || w.pendingStart?.previous?.state === 'queued')
    )
      checkTaskOrder(record.tasks, plan, next);
  }
}

function view(record: ProjectRecord, folder: string): ProjectView {
  return {
    id: record.id,
    name: record.name,
    goal: record.goal,
    cwd: record.cwd,
    folder,
    lead: record.lead,
    ...(record.earlierLeads && { earlierLeads: record.earlierLeads }),
    tasks: record.tasks.map(({ id, title: planTitle, state, workers, resolvedSummary }) => {
      // Only a record older than titles whose PLAN.md is gone has none.
      const title = planTitle ?? id;
      return {
        id,
        title,
        state,
        ...(resolvedSummary && { resolvedSummary }),
        workers: workers.map(
          ({
            id,
            title: workerTitle,
            label,
            harness,
            state,
            modelId,
            appSessionId,
            pullRequestUrl,
            sharedWorktreeFrom,
            lastReport,
            reportedAt,
            changedFiles,
            worktree,
            baseCommit,
          }) => ({
            id,
            title: workerTitle ?? title,
            label,
            harness,
            state,
            ...(modelId && { modelId }),
            ...(appSessionId && { appSessionId }),
            ...(pullRequestUrl && { pullRequestUrl }),
            ...(sharedWorktreeFrom && { sharedWorktreeFrom }),
            ...(lastReport && { lastReport }),
            ...(reportedAt !== undefined && { reportedAt }),
            ...(changedFiles !== undefined && { changedFiles }),
            ...(worktree && baseCommit && !sharedWorktreeFrom && { baseCommit }),
          }),
        ),
      };
    }),
    // A gate exposes only the request ID or command from its step.
    waiting: record.waiting.map((item) => ({
      id: item.id,
      kind: item.kind,
      ...(item.taskId ? { taskId: item.taskId } : {}),
      ...(item.workerId ? { workerId: item.workerId } : {}),
      text: item.text,
      options: item.options,
      ...(item.kind === 'gate' && 'requestId' in item.step
        ? { requestId: item.step.requestId }
        : {}),
      ...(item.kind === 'gate' && 'command' in item.step && item.step.command
        ? { command: item.step.command }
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
