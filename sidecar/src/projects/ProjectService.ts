import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { ProjectFileEntry, ProjectView, ProviderKind } from '@droidex/protocol';

import { parsePlan, renderLead, renderTeam } from './formats.js';
import { ProjectFolder } from './projectFolder.js';
import { ProjectStore } from './projectStore.js';
import type { ProjectRecord } from './types.js';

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

  read(projectId: string): ProjectView {
    return view(this.record(projectId));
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
        await this.save([record, ...this.records]);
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
      if (archived) next.archivedAt = this.now();
      else delete next.archivedAt;
      return view(await this.replace(next));
    });
  }

  /** Removes the record and its folder. The lead's and workers' chats stay as ordinary chats. */
  delete(projectId: string): Promise<void> {
    return this.change(async () => {
      this.record(projectId);
      await this.save(this.records.filter((record) => record.id !== projectId));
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
      const version = await this.folder.write(projectId, path, content, baseVersion);
      if (path === 'PLAN.md') {
        // PLAN.md owns the tasks; the record keeps each one's runtime state.
        const plan = parsePlan(content);
        if (plan.ok) {
          const tasks = plan.value.tasks.map(
            (task) =>
              record.tasks.find((known) => known.id === task.id) ?? {
                id: task.id,
                state: 'planned' as const,
              },
          );
          await this.writeLead(await this.update(projectId, { tasks }));
        }
      }
      return version;
    });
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
    await this.save(this.records.map((known) => (known.id === next.id ? next : known)));
    return next;
  }

  private async save(records: ProjectRecord[]): Promise<void> {
    await this.store.save(records);
    this.records = records;
    this.published(this.list());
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
