import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isRecord, type Teammate } from '@droidex/protocol';
import { teammateSchema } from '@droidex/protocol/wire';
import { z } from 'zod';
import { chatFolder, droidexHistoryDir } from '../droidexPaths.js';
import { errMsg } from '../errors.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { paragraphs } from '../toolGuide.js';
import { isBotName, teammateKey } from './teammateTags.js';

const FIRST_LINE = 'These are your current instructions. They replace earlier ones.';
const SHARED_INSTRUCTIONS =
  'Result first and short, naming what you checked (such as the branch, commit or state). Decide small things yourself and state your assumptions. session_list shows every chat you are working in; check it before saying what you are working on.';
const COMMON_INSTRUCTIONS =
  "This is one piece of your work: do it yourself here, even when your instructions say that you lead a team. Don't use a question tool; if blocked, end with the question. Your last message goes back as your answer. Save pictures to DROIDEX's outputs folder and name each full path.";
/** For the run of an automation, which no chat waits for. */
export const SCHEDULED_GUIDANCE =
  '# Your schedule\nYour schedule started this chat, so nobody waits for its answer or reads along. Before your last message, tell Bot what needs the user or a fix, or what blocks you: session_send with "Bot" as sessionId, short and complete, since Bot acts on it and the user reads it. Stay quiet when there is nothing.';
const OWN_COMMON_INSTRUCTIONS =
  'This is your own conversation, where the user, their chats and Bot all write to you. You own this work and stand for the result. How you get there is yours to decide for each task: do it yourself here, or hand it to jobs of your own that work beside you. Do it yourself unless your instructions say that you lead a team, or it splits into parts worth doing at the same time. A job is session_start with your own name as teammate and the folder it is about; it knows only what you write it, so add what you know of the work. End your turn while jobs work: that keeps you free for the next message, and the answer goes back once they finish. Check what they bring, then say plainly what is to be fixed. When asked to look again at the same work, write to that job with session_send instead of starting another; session_read checks your jobs. When asked about "my changes" or "this project", take the folder the user worked in last from session_list (workspaceFolders) and go ahead; if none, ask which folder. It is never your own folder. When you learn something nobody asked about that needs the user or a fix, tell "Bot" with session_send. Asked to do your work on every pull request from now on, set onPullRequest for yourself with teammate_save and say it covers those that chats in DROIDEX open; make an automation only for a time or a rhythm. Each scheduled run is a job beside this chat. Reply like a text message.';

function byName(saved: readonly Teammate[], name: string): Teammate | undefined {
  const key = teammateKey(name);
  return saved.find((item) => item.name.toLowerCase() === key);
}

/** The teammate an agent asked for, or an error that tells it who there is. */
export function teammateNamed(saved: readonly Teammate[], name: string): Teammate {
  const teammate = byName(saved, name);
  if (teammate) return teammate;
  const names = saved.map((item) => item.name);
  throw new Error(`No teammate is named "${name}". Saved: ${names.join(', ') || 'none'}.`);
}

/** The user's saved teammates, in teammates.json. */
export class TeammateStore {
  private items?: readonly Teammate[];
  private writes = Promise.resolve();

  constructor(private readonly file = join(droidexHistoryDir(), 'teammates.json')) {}

  list(): readonly Teammate[] {
    return this.load();
  }

  byId(id: string | undefined): Teammate | undefined {
    return id === undefined ? undefined : this.load().find((item) => item.id === id);
  }

  byName(name: string): Teammate | undefined {
    return byName(this.load(), name);
  }

  readonly has = (name: string): boolean => this.byName(name) !== undefined;

  named(name: string): Teammate {
    return teammateNamed(this.load(), name);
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
    const folder = `Your own folder is "${chatFolder(teammate)}". Keep there what should last and is too long to remember, such as notes, checklists and scripts. It is not a project.`;
    const opening =
      own && teammate.hello ? `You opened this conversation with: "${teammate.hello}"` : '';
    return paragraphs(
      [FIRST_LINE, who, common, folder, opening, memory ?? '', teammate.instructions].join('\n'),
    ).join('\n');
  }

  /** The teammate as it would be saved, or an error that says why it cannot be. */
  checked(input: Teammate, among: readonly Teammate[] = this.load()): Teammate {
    const { success, data, error } = teammateSchema.safeParse(input);
    if (!success) throw new Error(error.issues.map(({ message }) => message).join(' '));
    if (isBotName(data.name)) throw new Error('Bot already has that name. Choose another one.');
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

  /**
   * Takes in another machine's teammates. They carry no time of change, so the
   * incoming one wins. One that could not be saved here is left out.
   */
  mergeFromPeer(
    incoming: readonly Teammate[],
  ): Promise<{ changed: boolean; merged: readonly Teammate[] }> {
    return this.mutate((current) => {
      let next = current;
      for (const input of incoming) {
        const { success, data } = teammateSchema.safeParse(input);
        if (!success || isBotName(data.name)) continue;
        const sameName = byName(next, data.name);
        if (sameName && sameName.id !== data.id) continue;
        const index = next.findIndex((item) => item.id === data.id);
        if (index < 0) next = [...next, data];
        else if (!isDeepStrictEqual(next[index], data)) next = next.with(index, data);
      }
      return { next, result: { changed: next !== current, merged: next } };
    });
  }

  private mutate<T>(
    plan: (current: readonly Teammate[]) => { next: readonly Teammate[]; result: T },
  ) {
    const run = this.writes.then(async () => {
      const current = this.load();
      const { next, result } = plan(current);
      if (next === current) return result;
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

  private load(): readonly Teammate[] {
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
