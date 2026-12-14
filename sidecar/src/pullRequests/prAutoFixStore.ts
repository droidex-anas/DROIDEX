import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPrAutoFixWatch, type PrAutoFixWatch } from '@droidex/protocol';
import { z } from 'zod';
import { writeFileAtomically } from '../projects/atomicWrite.js';

const ids = z.array(z.string());
const stored = z.object({
  watch: z.custom<PrAutoFixWatch>(isPrAutoFixWatch),
  // Older watches included the run URL, which changes on a rerun of the same check.
  seenFailedChecks: ids.transform((keys) =>
    keys.map((key) => {
      const parts: unknown = JSON.parse(key);
      if (!Array.isArray(parts) || parts.length !== 5) return key;
      parts.splice(3, 1);
      return JSON.stringify(parts);
    }),
  ),
  seenCommentIds: ids,
  seenReviewIds: ids,
  seenThreadIds: ids,
  previousPrUrl: z.string().optional(),
  pendingConflictSha: z.string().optional(),
  baseline: z.boolean(),
  outsideClientId: z.string().min(1).optional(),
  userManaged: z.boolean().optional(),
});
export type StoredWatch = z.infer<typeof stored>;

export class PrAutoFixStore {
  private readonly file: string;
  private unreadable = false;
  private writing = Promise.resolve();
  constructor(directory: string) {
    this.file = join(directory, 'pr-autofix.json');
  }
  load() {
    try {
      return z.array(stored).parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
      this.unreadable = true;
      console.error('Cannot read pr-autofix.json. Auto-fix PR is paused to preserve the file.');
      return [];
    }
  }
  save(watches: () => Iterable<StoredWatch>) {
    if (this.unreadable) return Promise.reject(new Error('Watch storage is unreadable.'));
    const write = () => writeFileAtomically(this.file, JSON.stringify([...watches()]));
    this.writing = this.writing.then(write, write);
    return this.writing;
  }
  flush() {
    return this.writing;
  }
}
