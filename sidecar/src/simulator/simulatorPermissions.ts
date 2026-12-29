import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Autonomy, SessionInteractionMode } from '@droidex/protocol';
import { z } from 'zod';
import { droidexUserDataDir } from '../droidexPaths.js';
import { canonicalPath } from '../filesystemPaths.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';

const fileSchema = z.object({ folders: z.array(z.string().min(1)) }).strict();

/** What an agent does that changes nothing, so that it may do it while it plans. */
const LOOKING = new Set(['devices', 'read', 'screenshot', 'point_out']);

/**
 * The project folders whose apps agents may build and use in the simulator. The
 * sidecar is their one owner. A build runs the project's own scripts on the Mac,
 * so a folder counts by its real path: a link to it is no other project.
 */
export class SimulatorPermissions {
  private folders: Set<string> | null = null;
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly file = join(droidexUserDataDir(), 'simulator-folders.json')) {}

  /** Whether an agent may do this without asking. A chat outside a project has no folder. */
  mayUse(
    autonomy: Autonomy,
    mode: SessionInteractionMode,
    action: string,
    folder: string | null,
  ): boolean {
    if (mode === 'spec') return LOOKING.has(action);
    if (autonomy === 'high' || autonomy === 'bypass') return true;
    return folder !== null && this.load().has(canonicalPath(folder));
  }

  list(): string[] {
    return [...this.load()].sort((a, b) => a.localeCompare(b));
  }

  /** Applies at once; resolves when it is saved. */
  allow(folder: string): Promise<void> {
    this.load().add(canonicalPath(folder));
    return this.save();
  }

  /** Takes back one of the listed folders. Applies at once; resolves when it is saved. */
  remove(folder: string): Promise<void> {
    this.load().delete(folder);
    return this.save();
  }

  private save(): Promise<void> {
    const content = `${JSON.stringify({ folders: this.list() }, null, 2)}\n`;
    const write = this.writes.then(() => writeFileAtomically(this.file, content));
    this.writes = write.catch(() => undefined);
    return write;
  }

  // A file that cannot be read stops the simulator tools rather than losing folders at the next save.
  private load(): Set<string> {
    if (this.folders) return this.folders;
    try {
      this.folders = new Set(fileSchema.parse(JSON.parse(readFileSync(this.file, 'utf8'))).folders);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
        throw new Error(`DROIDEX could not read ${this.file}. Fix or delete it, then try again.`, {
          cause: error,
        });
      this.folders = new Set();
    }
    return this.folders;
  }
}
