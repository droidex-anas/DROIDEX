import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type {
  ProjectFileEntry,
  ProjectTaskState,
  ProjectView,
  ProviderKind,
} from '@droidex/protocol';

import {
  editTeamLine,
  parsePlan,
  renderLead,
  renderPlan,
  renderTeam,
  type Plan,
} from './formats.js';
import { ProjectFolder } from './projectFolder.js';
import { ProjectStore } from './projectStore.js';
import type { LeadWake, ProjectRecord, ProjectWake, PullRequestSeen } from './types.js';

/** Lead wakes per goal before the lead waits for the user. */
export const WAKE_CAP = 10;
/** Id of the one "Waiting on you" item the cap raises. */
export const WAKE_CAP_ITEM_ID = 'wake-cap';
const STORED_WAKE_LIMIT = 5;
const WAKE_AHEAD_LIMIT_MS = 24 * 60 * 60_000;
const INBOX_LIMIT = 100;
const WORKER_LIMIT = 3;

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
    now: () => number = Date.now,
  ): Promise<ProjectService> {
    const store = new ProjectStore(join(root, 'records.json'));
    return new ProjectService(store, new ProjectFolder(root), await store.load(), published, now);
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

  read(projectId: string): ProjectView {
    return view(this.record(projectId));
  }

  leadRecord(projectId: string): Readonly<ProjectRecord> {
    const record = this.records.find((candidate) => candidate.id === projectId);
    if (!record) throw new Error('This Project was deleted. Nothing was changed.');
    if (record.archivedAt !== undefined)
      throw new Error('This Project was archived. Nothing was changed.');
    return record;
  }

  async readPlan(projectId: string) {
    this.leadRecord(projectId);
    const file = await this.folder.readIfPresent(projectId, 'PLAN.md');
    if (!file) return undefined;
    const plan = parsePlan(file.content);
    if (!plan.ok) throw new Error(plan.problems.join('\n'));
    return { ...file, ...plan.value };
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
      const record = await this.update(projectId, { name: trimmed });
      await this.writeLead(record);
      return view(record);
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
        next.waiting = withoutCapItem(next);
      } else delete next.archivedAt;
      return view(await this.writeLeadAfter(await this.replace(next)));
    });
  }

  /** Removes the record and its folder. The lead's and workers' chats stay as ordinary chats. */
  delete(projectId: string): Promise<void> {
    return this.change(async () => {
      this.record(projectId);
      await this.save(
        this.records.filter((record) => record.id !== projectId),
        projectId,
      );
      await this.folder.remove(projectId);
    });
  }

  files(projectId: string): Promise<ProjectFileEntry[]> {
    this.record(projectId);
    return this.folder.list(projectId);
  }

  readFile(projectId: string, path: string): Promise<{ content: string; version: string }> {
    this.record(projectId);
    return this.folder.read(projectId, path);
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
      return (await this.writePlan(record, content, baseVersion)).version;
    });
  }

  updatePlan(
    projectId: string,
    baseVersion: string | undefined,
    build: (record: Readonly<ProjectRecord>, previous: Plan | undefined) => Plan['tasks'],
  ) {
    return this.change(async () => {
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
      const tasks = build(record, current);
      return this.writePlan(record, renderPlan({ goal: record.goal, tasks }), baseVersion);
    });
  }

  private async writePlan(record: ProjectRecord, content: string, baseVersion?: string) {
    const plan = parsePlan(content);
    const dropped = plan?.ok
      ? record.tasks.filter(
          (known) => holdsSlot(known) && !plan.value.tasks.some((task) => task.id === known.id),
        )
      : [];
    if (dropped.length)
      throw new Error(
        `${dropped.map((task) => task.id).join(', ')} still has a worker. End it before taking the task out of the plan.`,
      );
    const version = await this.folder.write(record.id, 'PLAN.md', content, baseVersion);
    if (!plan.ok) throw new Error(plan.problems.join('\n'));
    const tasks = plan.value.tasks.map(
      (task) =>
        record.tasks.find((known) => known.id === task.id) ?? {
          id: task.id,
          state: 'planned' as const,
        },
    );
    await this.writeLead(await this.update(record.id, { tasks }));
    return { version, tasks };
  }

  remember(
    projectId: string,
    section: 'rules' | 'decisions' | 'routing',
    text: string,
    replaces?: string,
  ) {
    return this.change(async () => {
      this.leadRecord(projectId);
      const file = await this.folder.read(projectId, 'TEAM.md');
      const content = editTeamLine(file.content, section, text, replaces);
      if (content === file.content) return { section, changed: false, version: file.version };
      const version = await this.folder.write(projectId, 'TEAM.md', content, file.version);
      return { section, changed: true, version };
    });
  }

  saveLeadState(
    record: Readonly<ProjectRecord>,
    fields: Partial<Pick<ProjectRecord, 'tasks' | 'waiting'>>,
    brief?: { path: string; content: string; baseVersion?: string; planVersion: string },
  ) {
    return this.change(async () => {
      if (this.leadRecord(record.id) !== record)
        throw new Error('This Project changed. Check list_agents and try again.');
      if (brief) {
        const plan = await this.folder.read(record.id, 'PLAN.md');
        if (plan.version !== brief.planVersion)
          throw new Error('PLAN.md changed. Check list_agents and start the task again.');
        await this.folder.write(record.id, brief.path, brief.content, brief.baseVersion);
      }
      await this.writeLead(await this.replace({ ...record, ...fields }));
    });
  }

  async briefVersion(projectId: string, taskId: string) {
    this.leadRecord(projectId);
    return (await this.folder.readIfPresent(projectId, `tasks/${taskId}/BRIEF.md`))?.version;
  }

  /** Stores a wake the lead set, replacing the one with its id or, for a pull request, its URL. */
  setWake(projectId: string, wake: ProjectWake): Promise<ProjectWake> {
    return this.change(async () => {
      const record = this.liveRecord(projectId);
      if (wake.kind === 'time' && wake.at > this.now() + WAKE_AHEAD_LIMIT_MS)
        throw new Error(
          "Wakes can be at most 24 hours ahead. Set a later one when you're next woken.",
        );
      const replaces = (known: ProjectWake) =>
        known.id === wake.id ||
        (wake.kind === 'pull-request' && known.kind === 'pull-request' && known.url === wake.url);
      const prior = record.wakes.find(replaces);
      const kept = record.wakes.filter((known) => !replaces(known));
      if (kept.length >= STORED_WAKE_LIMIT)
        throw new Error('This Project already has 5 wakes set. They clear when they fire.');
      const stored: ProjectWake =
        wake.kind === 'pull-request' &&
        !wake.seen &&
        prior?.kind === 'pull-request' &&
        prior.url === wake.url &&
        prior.seen
          ? { ...wake, seen: prior.seen }
          : wake;
      await this.writeLeadAfter(await this.replace({ ...record, wakes: [...kept, stored] }));
      return stored;
    });
  }

  /** Queues the user's message or a worker's report for the lead's next turn. */
  queueWake(projectId: string, wake: { kind: 'message' | 'report'; text: string }): Promise<void> {
    return this.change(async () => {
      const record = this.liveRecord(projectId);
      if (!wake.text.trim()) throw new Error('A wake needs text.');
      // The user's own messages are never refused, even when held reports fill the inbox.
      if (wake.kind === 'report' && record.inbox.length >= INBOX_LIMIT)
        throw new Error(
          `The lead already has ${String(INBOX_LIMIT)} wakes waiting. Try again once it has read them.`,
        );
      await this.replace({
        ...record,
        inbox: [...record.inbox, this.leadWake(wake.kind, wake.text)],
      });
    });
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
      if (record.goalWakes < WAKE_CAP) return record.inbox;
      const messages = record.inbox.filter((wake) => wake.kind === 'message');
      const heldBack = record.inbox.length > messages.length;
      if (heldBack && !record.waiting.some((item) => item.id === WAKE_CAP_ITEM_ID)) {
        const item = {
          id: WAKE_CAP_ITEM_ID,
          kind: 'question' as const,
          text: `The lead has been woken ${String(WAKE_CAP)} times on this goal. Continue for ${String(WAKE_CAP)} more wakes, or stop?`,
          options: ['Continue', 'Stop'],
          createdAt: this.now(),
        };
        await this.writeLeadAfter(
          await this.replace({ ...record, waiting: [...record.waiting, item] }),
        );
      }
      return messages;
    });
  }

  /**
   * The lead took these wakes: they leave the inbox and count once against the
   * goal. Wakes that were cleared meanwhile (Stop, archive) do not count.
   */
  settleLeadWake(projectId: string, wakeIds: readonly string[]): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (!record?.inbox.some((wake) => wakeIds.includes(wake.id))) return;
      const inbox = record.inbox.filter((wake) => !wakeIds.includes(wake.id));
      await this.replace({ ...record, inbox, goalWakes: record.goalWakes + 1 });
    });
  }

  /** The user's "Continue" at the cap: ten more wakes, and what was held goes out. */
  continueGoal(projectId: string): Promise<void> {
    return this.change(async () => {
      const record = this.liveRecord(projectId);
      await this.writeLeadAfter(
        await this.replace({ ...record, goalWakes: 0, waiting: withoutCapItem(record) }),
      );
    });
  }

  /** The user's "Stop" at the cap: held reports and every stored wake are dropped; the user's messages stay. */
  stopGoal(projectId: string): Promise<void> {
    return this.change(async () => {
      const record = this.liveRecord(projectId);
      await this.writeLeadAfter(
        await this.replace({
          ...record,
          inbox: record.inbox.filter((wake) => wake.kind === 'message'),
          wakes: [],
          waiting: withoutCapItem(record),
        }),
      );
    });
  }

  /**
   * Gives a task one of the three worker slots, or a place in the line when
   * they are taken. A task never jumps ahead of one that has waited longer.
   */
  admitWorker(
    projectId: string,
    taskId: string,
  ): Promise<{ state: 'working' } | { state: 'queued'; position: number }> {
    return this.change(async () => {
      const record = this.liveRecord(projectId);
      const task = record.tasks.find((known) => known.id === taskId);
      if (!task) throw new Error(`${taskId} is not in this Project's plan.`);
      if (holdsSlot(task)) return { state: 'working' };
      // Strictly later than everyone waiting, so two asks in one millisecond keep their order.
      const queuedAt =
        task.state === 'queued' && task.queuedAt !== undefined
          ? task.queuedAt
          : Math.max(this.now(), ...record.tasks.map((known) => (known.queuedAt ?? 0) + 1));
      const waiting = record.tasks.filter(
        (known) => known.state === 'queued' && known.id !== taskId,
      );
      const line = queueOrder([...waiting, { ...task, queuedAt }], record);
      const position = line.findIndex((known) => known.id === taskId) + 1;
      const free = WORKER_LIMIT - record.tasks.filter(holdsSlot).length;
      const admitted = position <= free;
      const next = admitted
        ? { ...withoutQueuedAt(task), state: 'working' as const }
        : { ...task, state: 'queued' as const, queuedAt };
      await this.writeLeadAfter(
        await this.replace({
          ...record,
          tasks: record.tasks.map((known) => (known.id === taskId ? next : known)),
        }),
      );
      return admitted ? { state: 'working' } : { state: 'queued', position };
    });
  }

  /** A task's worker ended or was withdrawn. Returns the queued tasks that now fit a slot, oldest first. */
  releaseWorker(
    projectId: string,
    taskId: string,
    state: Exclude<ProjectTaskState, 'queued' | 'working' | 'waiting on you'>,
  ): Promise<string[]> {
    return this.change(async () => {
      const record = this.liveRecord(projectId);
      if (!record.tasks.some((known) => known.id === taskId))
        throw new Error(`${taskId} is not in this Project's plan.`);
      const tasks = record.tasks.map((known) =>
        known.id === taskId ? { ...withoutQueuedAt(known), state } : known,
      );
      const next = { ...record, tasks };
      await this.writeLeadAfter(await this.replace(next));
      const free = WORKER_LIMIT - tasks.filter(holdsSlot).length;
      return queueOrder(
        tasks.filter((known) => known.state === 'queued'),
        next,
      )
        .slice(0, Math.max(free, 0))
        .map((known) => known.id);
    });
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

  /** The Project for a call that changes what the lead is doing: it must exist and not be archived. */
  private liveRecord(projectId: string): ProjectRecord {
    const record = this.record(projectId);
    if (record.archivedAt !== undefined) throw new Error('That Project is archived.');
    return record;
  }

  private writeLeadAfter(record: ProjectRecord): Promise<ProjectRecord> {
    return this.writeLead(record).then(() => record);
  }

  private change<T>(work: () => Promise<T>): Promise<T> {
    const result = this.changing.then(work, work);
    this.changing = result.catch(() => undefined);
    return result;
  }

  private record(projectId: string): ProjectRecord {
    const record = this.records.find((candidate) => candidate.id === projectId);
    if (!record) throw new Error('That Project no longer exists.');
    return record;
  }

  private update(
    projectId: string,
    fields: Partial<Pick<ProjectRecord, 'name' | 'tasks'>>,
  ): Promise<ProjectRecord> {
    return this.replace({ ...this.record(projectId), ...fields });
  }

  private async replace(record: ProjectRecord): Promise<ProjectRecord> {
    const next = { ...record, updatedAt: this.now() };
    await this.save(
      this.records.map((known) => (known.id === next.id ? next : known)),
      next.id,
    );
    return next;
  }

  private async save(records: ProjectRecord[], changedId: string): Promise<void> {
    await this.store.save(records);
    this.records = records;
    this.published(this.list());
    for (const listener of this.listeners) listener(changedId);
  }

  private async writeLead(record: ProjectRecord): Promise<void> {
    const plan = await this.folder.read(record.id, 'PLAN.md').then(
      ({ content }) => parsePlan(content),
      () => undefined,
    );
    await this.folder.put(
      record.id,
      'LEAD.md',
      renderLead(record, plan?.ok ? plan.value : undefined),
    );
  }
}

function withoutCapItem(record: Readonly<ProjectRecord>): ProjectRecord['waiting'] {
  return record.waiting.filter((item) => item.id !== WAKE_CAP_ITEM_ID);
}

/** A task holds a worker slot while its worker runs, or waits on the user with its worker still open. */
function holdsSlot(task: ProjectRecord['tasks'][number]): boolean {
  return (
    task.state === 'working' ||
    (task.state === 'waiting on you' && task.workerAppSessionId !== undefined)
  );
}

function withoutQueuedAt(task: ProjectRecord['tasks'][number]): ProjectRecord['tasks'][number] {
  const { queuedAt, ...rest } = task;
  return queuedAt === undefined ? task : rest;
}

/** Queued tasks in the order they will start: longest waiting first, then by place in the plan. */
function queueOrder(
  queued: ProjectRecord['tasks'],
  record: Readonly<ProjectRecord>,
): ProjectRecord['tasks'] {
  const place = (task: ProjectRecord['tasks'][number]) =>
    record.tasks.findIndex((known) => known.id === task.id);
  return [...queued].sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0) || place(a) - place(b));
}

function view(record: ProjectRecord): ProjectView {
  return {
    id: record.id,
    name: record.name,
    goal: record.goal,
    cwd: record.cwd,
    lead: record.lead,
    tasks: record.tasks,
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
