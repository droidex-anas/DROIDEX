import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { ProjectFileEntry } from '@droidex/protocol';

import { writeFileAtomically } from './atomicWrite.js';
import { parseBrief, parseHandoff, parsePlan, parseTeam, type Parsed } from './formats.js';

/* Every file a Project folder may hold. Anything else is refused, which also
   keeps a request path from leaving the folder. */
const TOP_FILE = /^(TEAM|PLAN|LEAD)\.md$/;
const TASK_FILE = /^tasks\/(T[1-9]\d*)\/(?:workers\/W[1-9]\d*\/)?(BRIEF|HANDOFF)\.md$/;
const NOTE_FILE = /^notes\/[a-z0-9-]{1,64}\.md$/;

export function workerFolder(taskId: string, workerId: string) {
  return `tasks/${taskId}/workers/${workerId}`;
}

export function fileVersion(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/** The Project folders under `<root>/<projectId>/`. Only ProjectService calls this. */
export class ProjectFolder {
  constructor(private readonly root: string) {}

  async notes(projectId: string) {
    const directory = join(this.folder(projectId), 'notes');
    const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    });
    return Promise.all(
      entries
        .filter((entry) => entry.isFile() && NOTE_FILE.test(`notes/${entry.name}`))
        .map(async ({ name }) => {
          const path = `notes/${name}`;
          const updatedAt = (await stat(join(directory, name))).mtimeMs;
          return { path, updatedAt };
        }),
    );
  }

  async modifiedAt(projectId: string, path: string) {
    try {
      return Math.trunc((await stat(join(this.folder(projectId), checkedPath(path)))).mtimeMs);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async list(projectId: string): Promise<ProjectFileEntry[]> {
    const folder = this.folder(projectId);
    const names = await readdir(folder, { recursive: true });
    const paths = names
      .map((name) => name.split(sep).join('/'))
      .filter(isProjectFile)
      .sort();
    return Promise.all(
      paths.map(async (path) => {
        const file = join(folder, path);
        const [content, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
        return { path, version: fileVersion(content), updatedAt: info.mtimeMs };
      }),
    );
  }

  async read(projectId: string, path: string): Promise<{ content: string; version: string }> {
    const file = await this.readIfPresent(projectId, path);
    if (!file) throw new Error(`${path} does not exist yet.`);
    return file;
  }

  async readIfPresent(projectId: string, path: string) {
    const content = await this.current(projectId, checkedPath(path));
    return content === undefined ? undefined : { content, version: fileVersion(content) };
  }

  /**
   * Writes a file the lead, a worker or the user edited. Without `baseVersion`
   * the file must not exist yet; with it, the file must still be at that
   * version, so two editors cannot overwrite each other.
   */
  async write(
    projectId: string,
    path: string,
    content: string,
    baseVersion?: string,
    checkCurrent?: () => void,
  ): Promise<string> {
    if (checkedPath(path) === 'LEAD.md')
      throw new Error('LEAD.md is written by DROIDEX from the Project record.');
    const current = await this.current(projectId, path);
    if (current !== undefined && baseVersion === undefined)
      throw new Error(`${path} already exists; read it and edit that version.`);
    if (
      baseVersion !== undefined &&
      (current === undefined || fileVersion(current) !== baseVersion)
    )
      throw new Error(`${path} changed since you read it; read it again and redo the edit.`);
    const problems = fileProblems(path, content);
    if (problems.length) throw new Error(problems.join('\n'));
    await writeFileAtomically(join(this.folder(projectId), path), content, checkCurrent);
    return fileVersion(content);
  }

  /** A failed record save must be able to put back even an unfinished hand edit. */
  async restore(
    projectId: string,
    path: string,
    previous: string | undefined,
    modifiedAt?: number,
  ): Promise<void> {
    const file = join(this.folder(projectId), checkedPath(path));
    if (previous === undefined) await rm(file, { force: true });
    // Rolling back a report must not make an old handoff look fresh.
    else await writeFileAtomically(file, previous, undefined, modifiedAt);
  }

  /** Writes a file DROIDEX renders itself, such as LEAD.md. */
  async put(projectId: string, path: 'TEAM.md' | 'LEAD.md', content: string): Promise<void> {
    await writeFileAtomically(join(this.folder(projectId), path), content);
  }

  async remove(projectId: string): Promise<void> {
    await rm(this.folder(projectId), { recursive: true, force: true });
  }

  private folder(projectId: string): string {
    return join(this.root, projectId);
  }

  private async current(projectId: string, path: string): Promise<string | undefined> {
    try {
      let file = this.folder(projectId);
      for (const part of path.split('/')) {
        file = join(file, part);
        if ((await lstat(file)).isSymbolicLink())
          throw new Error(`${path} must not link to another Project file or folder.`);
      }
      return await readFile(file, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }
}

function isProjectFile(path: string): boolean {
  return TOP_FILE.test(path) || TASK_FILE.test(path) || NOTE_FILE.test(path);
}

function checkedPath(path: string): string {
  if (!isProjectFile(path))
    throw new Error(
      `${path} is not a Project file. Project files are TEAM.md, PLAN.md, LEAD.md, tasks/T<n>/BRIEF.md, tasks/T<n>/HANDOFF.md, their workers/W<n>/ copies, and notes/<name>.md, with a name of lowercase letters, digits and dashes.`,
    );
  return path;
}

function fileProblems(path: string, content: string): string[] {
  const parsed = fileGrammar(path, content);
  return parsed && !parsed.ok ? parsed.problems : [];
}

/** Notes are free text; every other file has a grammar. */
function fileGrammar(path: string, content: string): Parsed<unknown> | undefined {
  if (path === 'TEAM.md') return parseTeam(content);
  if (path === 'PLAN.md') return parsePlan(content);
  const [, taskId, file] = TASK_FILE.exec(path) ?? [];
  if (!taskId) return undefined;
  return file === 'BRIEF' ? parseBrief(content, taskId) : parseHandoff(content, taskId);
}
