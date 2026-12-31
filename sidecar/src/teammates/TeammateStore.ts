import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord, type Teammate } from '@droidex/protocol';
import { teammateSchema } from '@droidex/protocol/wire';
import { z } from 'zod';
import { droidexHistoryDir } from '../droidexPaths.js';
import { errMsg } from '../errors.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { paragraphs } from '../toolGuide.js';
import { PRESETS } from './presets.js';

const FIRST_LINE = 'These are your current instructions. They replace earlier ones.';
const COMMON_INSTRUCTIONS =
  "Decide small things yourself and say what you assumed. Don't use a question tool. If you can't go on, end your answer with the question. Your last message is your answer and goes back by itself: begin with the result, keep it under 3,000 characters, and say which commit or state you checked. Put pictures in the folder DROIDEX gives you for outputs and name each by its full path.";
const OWN_COMMON_INSTRUCTIONS =
  'This is your own conversation with the user. You have no folder here: work in the one they name, and session_list lists theirs. Jobs other chats gave you are chats of their own: session_list marks them with your name, and session_read tells you how one went. What they want done on a schedule you set up at once with automation_create, and each run is a job of yours, listed beside this chat. Decide small things yourself and say what you assumed. Answer like a text message, with the result first.';

/** The user's saved teammates, in teammates.json. */
export class TeammateStore {
  private items?: Teammate[];
  private writes = Promise.resolve();

  constructor(private readonly file = join(droidexHistoryDir(), 'teammates.json')) {}

  list(): readonly Teammate[] {
    return this.load();
  }

  byId(id: string): Teammate | undefined {
    return this.load().find((item) => item.id === id);
  }

  byName(name: string): Teammate | undefined {
    const key = name.trim().toLowerCase();
    return this.load().find((item) => item.name.toLowerCase() === key);
  }

  /** The teammate an agent asked for, or an error that tells it who there is. */
  named(name: string): Teammate {
    const teammate = this.byName(name);
    if (teammate) return teammate;
    const saved = this.load().map((item) => item.name);
    throw new Error(`No teammate is named "${name}". Saved: ${saved.join(', ') || 'none'}.`);
  }

  /**
   * One paragraph, because some harnesses are told only the paragraphs that
   * changed: an edit then sends all of it again, with its first sentence.
   */
  instructionsFor(id: string, own?: boolean, memory?: string): string | undefined {
    const teammate = this.byId(id);
    if (!teammate) return undefined;
    const common = own ? OWN_COMMON_INSTRUCTIONS : COMMON_INSTRUCTIONS;
    return paragraphs([FIRST_LINE, teammate.instructions, memory ?? '', common].join('\n')).join(
      '\n',
    );
  }

  /** `previous` is what this write replaced, whatever else was being saved. */
  save(input: Teammate): Promise<{ previous?: Teammate; saved: Teammate }> {
    return this.mutate((current) => {
      const parsed = teammateSchema.parse(input);
      const key = parsed.name.toLowerCase();
      if (current.some((item) => item.id !== parsed.id && item.name.toLowerCase() === key)) {
        throw new Error(`A teammate named "${parsed.name}" already exists.`);
      }
      const previous = current.find((item) => item.id === parsed.id);
      const next = previous
        ? current.map((item) => (item.id === parsed.id ? parsed : item))
        : [...current, parsed];
      return { next, result: { previous, saved: parsed } };
    });
  }

  remove(id: string): Promise<boolean> {
    return this.mutate((current) => {
      const next = current.filter((item) => item.id !== id);
      return { next, result: next.length !== current.length };
    });
  }

  private mutate<T>(plan: (current: readonly Teammate[]) => { next: Teammate[]; result: T }) {
    const run = this.writes.then(async () => {
      const { next, result } = plan(this.load());
      await writeFileAtomically(this.file, `${JSON.stringify(next, null, 2)}\n`);
      this.items = next;
      return result;
    });
    this.writes = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private load(): Teammate[] {
    if (this.items) return this.items;
    try {
      this.items = z.array(teammateSchema).parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch (error) {
      if (!(isRecord(error) && error.code === 'ENOENT')) {
        const aside = `${this.file}.unreadable-${String(Date.now())}`;
        try {
          renameSync(this.file, aside);
          console.error(`Teammates file was unreadable and moved to ${aside}: ${errMsg(error)}`);
        } catch {
          console.error(`Could not read teammates file: ${errMsg(error)}`);
        }
      }
      this.items = [...PRESETS];
    }
    return this.items;
  }
}
