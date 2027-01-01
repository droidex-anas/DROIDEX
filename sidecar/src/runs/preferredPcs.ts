import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { folderInMainCheckout, repositoryRoot } from '../gitWorktrees.js';
import { readJson } from '../jsonFiles.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import type { LinkedPc, LinkedPcs } from './runLink.js';

const savedPcs = z.record(z.object({ pcId: z.string(), pcName: z.string() }).optional());

/** The project's main checkout, so its worktrees share one choice. */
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
  async target(request: { pc?: string; folder?: string }, chatFolder: string | undefined) {
    const named = request.folder?.trim();
    if (!named && !chatFolder) throw new Error('This chat has no folder. Pass folder to run_on.');
    const folder = resolve(chatFolder ?? '', named ?? '');
    if (!existsSync(folder)) throw new Error(`Folder "${folder}" does not exist on this PC.`);
    const [project, pcs] = await Promise.all([projectOf(folder), this.pcs.list()]);
    return { folder, project, pc: this.choose(pcs, request.pc?.trim(), project) };
  }

  private choose(pcs: LinkedPc[], wanted: string | undefined, project: string): LinkedPc {
    if (pcs.length === 0) throw new Error('No other PC is linked yet.');
    const saved = this.saved[project];
    const name = wanted ?? saved?.pcName;
    const isMeant = (pc: LinkedPc) =>
      wanted
        ? pc.id === wanted || pc.name.toLowerCase() === wanted.toLowerCase()
        : pc.id === saved?.pcId;
    const found = name ? pcs.filter(isMeant) : pcs;
    if (found.length === 1) return found[0];
    const linked = `Linked: ${pcs.map((pc) => pc.name).join(', ')}.`;
    throw new Error(
      found.length > 1
        ? `More than one PC fits. Pass the id from pc_list as pc. ${linked}`
        : `${name ?? 'That PC'} is not linked. ${linked} Ask the user which one to use.`,
    );
  }
}
