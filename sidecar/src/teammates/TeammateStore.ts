import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord, type Teammate } from '@droidex/protocol';
import { teammateSchema } from '@droidex/protocol/wire';
import { z } from 'zod';
import { droidexHistoryDir } from '../droidexPaths.js';
import { errMsg } from '../errors.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { paragraphs } from '../toolGuide.js';

const FIRST_LINE = 'These are your current instructions. They replace earlier ones.';
const SHARED_INSTRUCTIONS =
  'Decide small things yourself and state your assumptions. session_list shows every chat you are working in; check it before saying what you are working on.';
const COMMON_INSTRUCTIONS =
  "Don't use a question tool; if blocked, end with the question. Your last message goes back as your answer: result first, and short, naming the commit or state you checked. Save pictures to DROIDEX's outputs folder and name each full path.";
const OWN_COMMON_INSTRUCTIONS =
  'This is your own conversation. You have no folder here: when asked about "my changes" or "this project", take the folder the user worked in last from session_list (workspaceFolders) and go ahead; if none, ask which folder, and never name your own chat\'s folder. When you start report_back chats for a message from another chat, your answer goes back after they finish; session_read checks your jobs. Each scheduled run is a job beside this chat. Reply like a text message: result first, and short.';

/** The user's saved teammates, in teammates.json. */
export class TeammateStore {
  private items?: Teammate[];
  private writes = Promise.resolve();

  constructor(private readonly file = join(droidexHistoryDir(), 'teammates.json')) {}

  list(): readonly Teammate[] {
    return this.load();
  }

  byId(id: string | undefined): Teammate | undefined {
    return id === undefined ? undefined : this.load().find((item) => item.id === id);
  }

  byName(name: string): Teammate | undefined {
    const key = name.trim().replace(/^@/, '').toLowerCase();
    return this.load().find((item) => item.name.toLowerCase() === key);
  }

  readonly has = (name: string): boolean => this.byName(name) !== undefined;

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
    const about = teammate.about.trim();
    const who = about ? `You are ${teammate.name}. ${about}` : `You are ${teammate.name}.`;
    const common = `${own ? OWN_COMMON_INSTRUCTIONS : COMMON_INSTRUCTIONS} ${SHARED_INSTRUCTIONS}`;
    return paragraphs(
      [FIRST_LINE, who, common, memory ?? '', teammate.instructions].join('\n'),
    ).join('\n');
  }

  /** The teammate as it would be saved, or an error that says why it cannot be. */
  checked(input: Teammate, among: readonly Teammate[] = this.load()): Teammate {
    const { success, data, error } = teammateSchema.safeParse(input);
    if (!success) throw new Error(error.issues.map(({ message }) => message).join(' '));
    const key = data.name.toLowerCase();
    if (among.some((item) => item.id !== data.id && item.name.toLowerCase() === key))
      throw new Error(`A teammate named "${data.name}" already exists.`);
    return data;
  }

  /** `previous` is what this write replaced, whatever else was being saved. */
  save(input: Teammate): Promise<{ previous?: Teammate; saved: Teammate }> {
    return this.mutate((current) => {
      const parsed = this.checked(input, current);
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
      this.items = [];
    }
    return this.items;
  }
}
