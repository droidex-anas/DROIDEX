import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { SuggestionSettings } from '@droidex/protocol';
import { droidexUserDataDir } from '../droidexPaths.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { predictionModelSchema, taskSearchSchema } from './suggestionsCommandSchema.js';

const settingsSchema = z.object({
  predictions: z.boolean(),
  predictionModel: predictionModelSchema,
  // A file from before these existed has none of them.
  botPredictions: z.boolean().default(true),
  suggestTeammates: z.boolean().default(true),
  learnHabits: z.boolean().default(false),
  tasks: z.boolean(),
  taskSearch: taskSearchSchema.default('off'),
  taskSearchModel: predictionModelSchema.default(null),
  leftOut: z.array(z.string()),
  tasksForgottenAt: z.number(),
});

/** The user's choices in Settings > Suggestions. The sidecar owns them, because turning one off stops its work. */
export class SuggestionSettingsFile {
  private saved?: SuggestionSettings;
  private writes = Promise.resolve();

  constructor(private readonly file = join(droidexUserDataDir(), 'suggestions.json')) {}

  get current(): SuggestionSettings {
    this.saved ??= this.read();
    return this.saved;
  }

  /** Applies at once; resolves when it is saved. */
  change(change: Partial<SuggestionSettings>): Promise<void> {
    this.saved = { ...this.current, ...change };
    const content = `${JSON.stringify(this.saved, null, 2)}\n`;
    // One at a time, so the last choice is the one that stays.
    const write = this.writes.then(() => writeFileAtomically(this.file, content));
    this.writes = write.catch(() => undefined);
    return write;
  }

  // A file that cannot be read may have turned something off, so nothing starts.
  private read(): SuggestionSettings {
    try {
      return settingsSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch (error) {
      const isNew = (error as NodeJS.ErrnoException).code === 'ENOENT';
      return {
        // Each one spends the user's tokens, so they turn it on themselves.
        predictions: false,
        // Bot is made to be answered with a press, and speaks far less often than a chat.
        botPredictions: isNew,
        suggestTeammates: isNew,
        predictionModel: null,
        learnHabits: false,
        tasks: isNew,
        taskSearch: 'off',
        taskSearchModel: null,
        leftOut: [],
        tasksForgottenAt: 0,
      };
    }
  }
}
