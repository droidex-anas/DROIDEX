import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { droidexUserDataDir } from '../../droidexPaths.js';
import { errMsg } from '../../errors.js';
import { writeFileAtomically } from '../../projects/atomicWrite.js';

const savedSchema = z.object({
  habits: z.array(z.string()),
  /** Lines the user removed, which are not to be learned again. */
  turnedDown: z.array(z.string()),
  lookedAt: z.number(),
  /** The newest moment the habits were learned from. */
  readTo: z.number(),
  /** Which wording of the questions they were learned for. */
  question: z.string(),
  /** Prompts the user typed by hand, by their hash. Nothing else in a chat counts as theirs. */
  typed: z.array(z.object({ appSessionId: z.string(), prompt: z.string(), ts: z.number() })),
});

export type SavedHabits = z.infer<typeof savedSchema>;

const NOTHING: SavedHabits = {
  habits: [],
  turnedDown: [],
  lookedAt: 0,
  readTo: 0,
  question: '',
  typed: [],
};

/** What was learned of how the user works, and not one word they typed. */
export class HabitsFile {
  private saved?: SavedHabits;
  private writes = Promise.resolve();

  constructor(private readonly file = join(droidexUserDataDir(), 'habits.json')) {}

  get current(): SavedHabits {
    this.saved ??= this.read();
    return this.saved;
  }

  /** Applies at once; resolves when it is saved. */
  change(change: Partial<SavedHabits>): Promise<void> {
    this.saved = { ...this.current, ...change };
    const content = `${JSON.stringify(this.saved, null, 2)}\n`;
    const write = this.writes.then(() => writeFileAtomically(this.file, content));
    this.writes = write.catch(() => undefined);
    return write;
  }

  private read(): SavedHabits {
    try {
      return savedSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error(`Could not read the learned habits: ${errMsg(error)}`);
      return NOTHING;
    }
  }
}
