import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { FactList } from './factList.js';
import type { Project, ProjectThreadRecord } from './types.js';

/* Both lists are handed whole to every thread that starts, so they stay a
   page: a team's notes for one project, and less for what outlives it. */
const NOTES_CHARS = 6_000;
const MEMORY_CHARS = 3_000;
const PLAN_CHARS = 6_000;

/**
 * What DROIDEX keeps for projects outside every checkout, so no branch ever
 * commits it: each project's shared folder, where its threads leave the work
 * they hand over and the notes they leave each other, and what leads remember
 * about a workspace from one project to the next.
 */
export class ProjectFiles {
  constructor(private readonly root: string) {}

  /** The folder every conversation of the project reads, made on first use. */
  folder(project: Project): string {
    const folder = this.folderPath(project.id);
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  // A project's id names its folder, so it must be one plain folder name.
  private folderPath(projectId: string): string {
    if (basename(projectId) !== projectId || projectId === '.' || projectId === '..')
      throw new Error('This project has an id that cannot name its shared folder.');
    return join(this.root, projectId);
  }

  /** Files a plan carried over from an older ledger, unless the lead already keeps one. */
  keepLegacyPlan(projectId: string, plan: string): void {
    const path = join(this.folderPath(projectId), 'PLAN.md');
    if (existsSync(path)) return;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, plan);
  }

  /** Where the lead keeps the plan it edits with its ordinary file tools. */
  planPath(project: Project): string {
    return join(this.folder(project), 'PLAN.md');
  }

  /** Whether the lead has written its plan yet. */
  hasPlan(project: Project): boolean {
    return existsSync(join(this.folderPath(project.id), 'PLAN.md'));
  }

  /** The lead's plan file, bounded like the notes handed to every thread. */
  plan(project: Project): string | undefined {
    const path = join(this.folderPath(project.id), 'PLAN.md');
    if (!existsSync(path)) return undefined;
    const plan = readFileSync(path, 'utf8');
    if (plan.length <= PLAN_CHARS) return plan;
    return `${plan.slice(0, PLAN_CHARS)}\n\n[The plan continues; read the rest in ${path}]`;
  }

  /** Where a thread keeps its handoff, whether or not it has written one yet. */
  handoffPath(project: Project, thread: ProjectThreadRecord): string {
    return join(this.folder(project), `${fileStem(thread)}.md`);
  }

  /** A thread's handoff file, once it has written one. */
  handoff(project: Project, thread: ProjectThreadRecord): string | undefined {
    const path = join(this.folderPath(project.id), `${fileStem(thread)}.md`);
    return existsSync(path) ? path : undefined;
  }

  /* Written synchronously: a turn settles in one step, and an await here would
     let the thread's next turn open before this one is reported. */
  saveReply(project: Project, thread: ProjectThreadRecord, reply: string, replyId: string): string {
    // One file per reply: an earlier report's path must keep showing its own reply.
    const name = `${fileStem(thread)}.reply-${replyId.replace(/[^a-z0-9]/gi, '').slice(0, 8)}.md`;
    const path = join(this.folder(project), name);
    writeFileSync(path, `# ${thread.title}: full reply\n\n${reply}\n`, { mode: 0o600 });
    return path;
  }

  /** What this project's agents worked out and left for each other. */
  notes(project: Project): FactList {
    return new FactList(join(this.folderPath(project.id), 'NOTES.md'), 'Team notes', NOTES_CHARS);
  }

  /** What leads have kept about a workspace across projects; none without a folder. */
  memory(cwd: string | undefined): FactList | undefined {
    if (!cwd?.trim()) return undefined;
    const home = repositoryHome(cwd);
    const name = createHash('sha1').update(home).digest('hex').slice(0, 16);
    return new FactList(join(this.root, 'memory', `${name}.md`), `Memory of ${home}`, MEMORY_CHARS);
  }
}

/* Named for a person reading the folder, and told apart by the start of the
   thread's id when two titles flatten to the same words. */
function fileStem(thread: ProjectThreadRecord): string {
  const words = thread.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${words || 'thread'}-${thread.appSessionId.slice(0, 8)}`;
}

/* The checkout a folder belongs to, with every worktree resolved to the
   repository it was cut from, so a project led from a worktree and its threads
   in theirs all share one memory. Read from disk rather than asked of Git,
   because it is needed while a project is read, which does not wait. */
function repositoryHome(cwd: string): string {
  const start = resolve(cwd);
  for (let folder = start; ; folder = dirname(folder)) {
    const dotGit = join(folder, '.git');
    if (existsSync(dotGit)) {
      if (statSync(dotGit).isDirectory()) return realpathSync(folder);
      // A worktree's .git is a file naming its place inside the repository's .git.
      const worktreeOf = /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/]/.exec(
        readFileSync(dotGit, 'utf8'),
      );
      return worktreeOf?.[1] ?? realpathSync(folder);
    }
    if (dirname(folder) === folder) return start;
  }
}
