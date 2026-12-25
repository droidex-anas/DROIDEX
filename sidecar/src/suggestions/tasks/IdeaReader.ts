import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type {
  PredictionModel,
  ProviderKind,
  SessionSummary,
  SuggestionSettings,
} from '@droidex/protocol';
import { errMsg } from '../../errors.js';
import type { TypedMessage } from '../../library/learnedMemories.js';
import type { ProviderAnswer, ProviderQuestion } from '../../providers/session.js';
import { isHidden } from '../../sidebar/chatOrganization.js';
import { typedIn, type TypedHistoryHost } from '../typedIn.js';
import {
  FIND_INSTRUCTIONS,
  findPrompt,
  ideasIn,
  WRITE_INSTRUCTIONS,
  writePrompt,
  writtenIn,
} from './ideaQuestions.js';
import { recentCommits } from './recentCommits.js';
import type { WrittenTask } from './reconcileTasks.js';
import { repositoryFacts } from './repositoryFacts.js';
import {
  LOOK_BACK,
  workspaceOf,
  type SuggestedTasks,
  type SuggestedTasksHost,
} from './SuggestedTasks.js';
import { mayHoldSecret } from './taskSignals.js';
import { coverage, sameTask, termsOf } from './taskWords.js';

/** Without a model id, the harness's own small one. */
export type AskedModel = Pick<PredictionModel, 'provider'> & Partial<PredictionModel>;

export interface IdeaReaderHost
  extends
    TypedHistoryHost,
    Pick<
      SuggestedTasksHost,
      'wants' | 'whenHistoryKnown' | 'chats' | 'organization' | 'isOwnChat' | 'pullRequests'
    > {
  settings: () => Pick<SuggestionSettings, 'taskSearch'>;
  /** The model the user chose, or a small one that is signed in. */
  asks: () => AskedModel | undefined;
  isAgentWorking: () => boolean;
  /** Nobody typed what a schedule sends. */
  isAutomationRun: (appSessionId: string) => Promise<boolean>;
  ask: (
    provider: ProviderKind,
    question: ProviderQuestion,
    signal: AbortSignal,
  ) => Promise<ProviderAnswer>;
}

const MINUTE = 60 * 1_000;
const DAY = 24 * 60 * MINUTE;
const LOOKS_EVERY = 10 * MINUTE;
const TAKES_AT_MOST = 20 * MINUTE;
const PERIOD = { daily: DAY, weekly: 7 * DAY };
/** How far back a reading goes at most: the first one, or one after a long break. */
const READS_BACK = 14 * DAY;
/** The user may still be about to do what they said today. */
const WAITS = DAY;
/** What one question holds, in characters. Shorter ones found no more and cost a quarter more. */
const LONGEST_READING = 30_000;
/** As many as the new chat screen shows. More are written once these are gone. */
const MOST_BRIEFS = 3;
const MOST_COMMITS = 12;

/**
 * Reads what the user typed in a repository's chats, once a day or week if they
 * turn it on, for ideas they mentioned and never went back to. An idea is noted
 * first. Once it has waited a day it is held against the repository and written
 * up as a prompt. The model gets text and no tools, and the reader works only
 * while no agent does.
 */
export class IdeaReader {
  private readonly timer: NodeJS.Timeout;
  private running?: AbortController;

  constructor(
    private readonly host: IdeaReaderHost,
    private readonly tasks: SuggestedTasks,
  ) {
    this.timer = setInterval(() => void this.look(), LOOKS_EVERY);
    this.timer.unref();
  }

  /** Its settings changed, so what it is reading for may no longer be wanted. */
  stop(): void {
    this.running?.abort();
  }

  close(): void {
    clearInterval(this.timer);
    this.stop();
  }

  /** Reads the next repository that is due, if any. */
  async look(): Promise<void> {
    const { taskSearch } = this.host.settings();
    const model = this.host.asks();
    if (taskSearch === 'off' || !model || this.running || this.host.isAgentWorking()) return;
    const workspace = this.nextDue(PERIOD[taskSearch]);
    if (!workspace) return;
    const running = (this.running = new AbortController());
    const signal = AbortSignal.any([running.signal, AbortSignal.timeout(TAKES_AT_MOST)]);
    let tokens = 0;
    const ask = async (instructions: string, prompt: string): Promise<string> => {
      const question = { cwd: this.cwdFor(workspace, model), instructions, prompt };
      const answer = await this.host.ask(
        model.provider,
        { ...question, modelId: model.modelId, effort: model.effort },
        signal,
      );
      signal.throwIfAborted();
      tokens += answer.tokens;
      return answer.text;
    };
    try {
      await this.host.whenHistoryKnown();
      const isDone =
        (await this.findIdeas(workspace, ask, signal)) && (await this.writeUp(workspace, ask));
      // Otherwise an agent started, and the rest is read once it is done.
      if (isDone) this.tasks.saveIdeaReading(workspace, { finishedAt: Date.now() });
    } catch (error) {
      if (running.signal.aborted) return;
      // Not paid for again before the next one is due.
      this.tasks.saveIdeaReading(workspace, { finishedAt: Date.now() });
      console.error(`Could not read for ideas: ${errMsg(error)}`);
    } finally {
      this.running = undefined;
      if (tokens > 0) console.log(`Read for ideas: ${String(tokens)} tokens`);
    }
  }

  private nextDue(period: number): string | undefined {
    const now = Date.now();
    const chats = this.ownChats(now - LOOK_BACK);
    return [...new Set(chats.map((chat) => workspaceOf(chat.cwd)))].find((workspace) => {
      const { finishedAt } = this.tasks.ideaReading(workspace);
      if (now - finishedAt < period || !this.host.wants(workspace) || !existsSync(workspace))
        return false;
      const since = finishedAt || now - READS_BACK;
      return (
        chats.some((chat) => chat.updatedAt > since && workspaceOf(chat.cwd) === workspace) ||
        this.waiting(workspace).length > 0
      );
    });
  }

  /** The user's own chats in a folder, newest first. */
  private ownChats(since: number): SessionSummary[] {
    return this.host
      .chats()
      .filter(
        (chat) =>
          chat.cwd &&
          chat.workspaceKind !== 'none' &&
          chat.updatedAt > since &&
          this.host.isOwnChat(chat) &&
          !isHidden(this.host.organization(chat.appSessionId)),
      )
      .sort((left, right) => right.updatedAt - left.updatedAt);
  }

  /** That harness's settings in the repository can name commands, so only where the user runs it. */
  private cwdFor(workspace: string, { provider }: AskedModel): string {
    const isUsedThere = this.ownChats(Date.now() - LOOK_BACK).some(
      (chat) => chat.provider === provider && workspaceOf(chat.cwd) === workspace,
    );
    return isUsedThere ? workspace : tmpdir();
  }

  /** Notes the ideas in what was typed since last time. False when an agent started meanwhile. */
  private async findIdeas(
    workspace: string,
    ask: (instructions: string, prompt: string) => Promise<string>,
    signal: AbortSignal,
  ): Promise<boolean> {
    const since = Math.max(this.tasks.ideaReading(workspace).readTo, Date.now() - READS_BACK);
    const chats: SessionSummary[] = [];
    for (const chat of this.ownChats(since))
      if (
        workspaceOf(chat.cwd) === workspace &&
        !(await this.host.isAutomationRun(chat.appSessionId))
      )
        chats.push(chat);
    const briefed = this.tasks.chatsOpenedWithBrief();
    const wanted = chats.map(({ appSessionId }) => ({
      appSessionId,
      since,
      openedWithBrief: briefed.has(appSessionId),
    }));
    const typed = (await typedIn(this.host, chats, wanted, signal)) ?? [];
    signal.throwIfAborted();
    for (const messages of inReadings(typed)) {
      if (this.host.isAgentWorking()) return false;
      const askedAt = Date.now();
      const known = this.tasks.standing(workspace);
      const answer = await ask(
        FIND_INSTRUCTIONS,
        findPrompt(
          messages,
          known.map(({ title }) => title),
        ),
      );
      const { ideas, settled } = ideasIn(answer, messages);
      const done = known.filter(({ title }) => settled.includes(title)).map(({ key }) => key);
      this.tasks.settle(workspace, done, askedAt);
      for (const { title, said, message } of ideas)
        this.tasks.addIdea(workspace, {
          title,
          said,
          saidAt: message.ts,
          chat: message.appSessionId,
        });
      const last = messages[messages.length - 1];
      this.tasks.saveIdeaReading(workspace, { readTo: last.ts + 1 });
    }
    return true;
  }

  /** Ideas that have waited long enough, the longest first. */
  private waiting(workspace: string): WrittenTask[] {
    const standing = this.tasks.standing(workspace);
    const written = standing.filter(({ prompt }) => prompt);
    const room = MOST_BRIEFS - written.filter(({ said }) => said !== null).length;
    // An agent may have written the same thing up meanwhile.
    const isWritten = ({ title }: WrittenTask) =>
      written.some((brief) => sameTask(termsOf(brief.title), termsOf(title)));
    return standing
      .filter((idea) => !idea.prompt && Date.now() - idea.ts >= WAITS && !isWritten(idea))
      .sort((left, right) => left.ts - right.ts)
      .slice(0, Math.max(room, 0));
  }

  /** Writes a prompt for the ideas that waited. False when an agent started meanwhile. */
  private async writeUp(
    workspace: string,
    ask: (instructions: string, prompt: string) => Promise<string>,
  ): Promise<boolean> {
    const ideas = this.waiting(workspace);
    if (ideas.length === 0) return true;
    if (this.host.isAgentWorking()) return false;
    const askedAt = Date.now();
    const commits = (await recentCommits(workspace, askedAt - LOOK_BACK)).filter(
      ({ text }) => !mayHoldSecret(text),
    );
    const material = await Promise.all(
      ideas.map(async (idea) => {
        const words = termsOf(idea.title).filter((word) => word.length > 2);
        const related = commits
          .map((commit) => ({ commit, share: coverage(words, new Set(termsOf(commit.text))) }))
          .filter(({ share }) => share > 0)
          .sort((left, right) => right.share - left.share);
        return {
          idea,
          files: await repositoryFacts(workspace, words),
          commits: related.slice(0, MOST_COMMITS).map(({ commit }) => commit),
        };
      }),
    );
    const isHere = new Set(
      this.ownChats(0).flatMap((chat) =>
        workspaceOf(chat.cwd) === workspace ? chat.appSessionId : [],
      ),
    );
    const pullRequests = this.host
      .pullRequests()
      .filter((watch) => watch.prState === 'OPEN' && watch.chats.some((chat) => isHere.has(chat)));
    const answer = await ask(
      WRITE_INSTRUCTIONS,
      writePrompt(material, pullRequests, commits.slice(0, MOST_COMMITS)),
    );
    for (const [place, brief] of writtenIn(answer)) {
      const idea = ideas[place] as WrittenTask | undefined;
      if (!idea) continue;
      if (brief) this.tasks.writeUp(workspace, idea, brief);
      else this.tasks.settle(workspace, [idea.key], askedAt);
    }
    return true;
  }
}

/** Cut where one question is full, oldest first. */
function inReadings(messages: readonly TypedMessage[]): TypedMessage[][] {
  const readings: TypedMessage[][] = [];
  let length = Infinity;
  for (const message of messages) {
    const { text, before = '', after = '' } = message;
    const added = text.length + before.length + after.length;
    if (length + added > LONGEST_READING) {
      readings.push([]);
      length = 0;
    }
    readings[readings.length - 1].push(message);
    length += added;
  }
  return readings;
}
