import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Project, ProjectThreadRecord } from './types.js';

/**
 * A project's shared folder: where its threads leave the work they hand over,
 * so a report names a file instead of carrying the work itself. DROIDEX owns
 * the folder; it sits outside every checkout, so no branch ever commits it.
 */
export class ProjectFiles {
  constructor(private readonly root: string) {}

  /** The folder every conversation of the project reads, made on first use. */
  folder(project: Project): string {
    const folder = join(this.root, project.id);
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  /** Where a thread keeps its handoff, whether or not it has written one yet. */
  handoffPath(project: Project, thread: ProjectThreadRecord): string {
    return join(this.folder(project), `${fileStem(thread)}.md`);
  }

  /** A thread's handoff file, once it has written one. */
  handoff(project: Project, thread: ProjectThreadRecord): string | undefined {
    const path = join(this.root, project.id, `${fileStem(thread)}.md`);
    return existsSync(path) ? path : undefined;
  }

  /* Written synchronously: a turn settles in one step, and an await here would
     let the thread's next turn open before this one is reported. */
  saveReply(project: Project, thread: ProjectThreadRecord, reply: string): string {
    const path = join(this.folder(project), `${fileStem(thread)}.reply.md`);
    writeFileSync(path, `# ${thread.title}: full reply\n\n${reply}\n`, { mode: 0o600 });
    return path;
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
