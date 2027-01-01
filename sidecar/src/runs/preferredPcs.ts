import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { folderInMainCheckout, repositoryRoot } from '../gitWorktrees.js';
import { readJson } from '../jsonFiles.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import type { LinkedPc, LinkedPcs } from './runLink.js';

const savedPcs = z.record(z.object({ pcId: z.string(), pcName: z.string() }).optional());

export interface RunTarget {
  folder: string;
  /** The project's main checkout, so its worktrees share one choice. */
  project: string;
  pc: LinkedPc;
}

async function projectOf(folder: string): Promise<string> {
  const root = await repositoryRoot(folder);
  return root ? folderInMainCheckout(root) : folder;
}

/** The PC each project runs on, as the user chose it. */
export class PreferredPcs {
  private readonly saved: z.infer<typeof savedPcs>;

  constructor(
    private readonly pcs: LinkedPcs,
    private readonly path: string,
  ) {
    this.saved = existsSync(path) ? savedPcs.parse(readJson(path)) : {};
  }

  /** The name of this folder's saved PC. */
  async nameFor(folder: string): Promise<string | undefined> {
    if (Object.keys(this.saved).length === 0) return undefined;
    return this.saved[await projectOf(folder)]?.pcName;
  }

  async save(project: string, pc: LinkedPc): Promise<void> {
    this.saved[project] = { pcId: pc.id, pcName: pc.name };
    await writeFileAtomically(this.path, JSON.stringify(this.saved));
  }

  /** Where a request really runs: its folder, that folder's project and the PC. */
  async target(
    request: { pc?: string; folder?: string },
    chatFolder: string | undefined,
  ): Promise<RunTarget> {
    const named = request.folder?.trim();
    if (!named && !chatFolder) throw new Error('This chat has no folder. Pass folder to run_on.');
    const folder = resolve(chatFolder ?? '', named ?? '');
    if (!existsSync(folder)) throw new Error(`Folder "${folder}" does not exist on this PC.`);
    const [project, pcs] = await Promise.all([projectOf(folder), this.pcs.list()]);
    return { folder, project, pc: this.choose(pcs, request.pc?.trim(), project) };
  }

  private choose(pcs: LinkedPc[], wanted: string | undefined, project: string): LinkedPc {
    if (pcs.length === 0) throw new Error('No other PC is linked yet.');
    const names = pcs.map(({ name }) => name).join(', ');
    const saved = this.saved[project];
    if (wanted) {
      const byId = pcs.find(({ id }) => id === wanted);
      const named = pcs.filter(({ name }) => name.toLowerCase() === wanted.toLowerCase());
      if (byId ?? named.length === 1) return byId ?? named[0];
      throw new Error(
        named.length > 1
          ? `More than one linked PC is named "${wanted}". Pass the id from pc_list.`
          : `No linked PC is named "${wanted}". Linked: ${names}.`,
      );
    }
    if (saved) {
      const pc = pcs.find(({ id }) => id === saved.pcId);
      if (pc) return pc;
      throw new Error(
        `This project runs on ${saved.pcName}, which is no longer linked. Linked: ${names}. Ask the user which one to use.`,
      );
    }
    if (pcs.length === 1) return pcs[0];
    throw new Error(`More than one PC is linked: ${names}. Pass pc.`);
  }
}
