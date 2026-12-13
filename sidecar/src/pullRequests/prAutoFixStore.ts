import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPrAutoFixWatch, type PrAutoFixWatch } from '@droidex/protocol';
import { z } from 'zod';
import { writeFileAtomically } from '../projects/atomicWrite.js';

const ids = z.array(z.string());
const stored = z.object({
  watch: z.custom<PrAutoFixWatch>(isPrAutoFixWatch),
  seenFailedChecks: ids,
  seenCommentIds: ids,
  seenReviewIds: ids,
  seenThreadIds: ids,
  pendingConflictSha: z.string().optional(),
  baseline: z.boolean(),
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
  save(watches: Iterable<StoredWatch>) {
    if (this.unreadable) return Promise.reject(new Error('Watch storage is unreadable.'));
    const content = JSON.stringify([...watches]);
    const write = () => writeFileAtomically(this.file, content);
    this.writing = this.writing.then(write, write);
    return this.writing;
  }
  flush() {
    return this.writing;
  }
}
