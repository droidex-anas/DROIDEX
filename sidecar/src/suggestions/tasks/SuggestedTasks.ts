import { isDeepStrictEqual } from 'node:util';
import { existsSync } from 'node:fs';
import type {
  BotSuggestedTask,
  ChatOrganization,
  PrWatch,
  SessionSummary,
  SuggestedTask,
  SuggestedTaskSource,
  SuggestionsEvent,
} from '@droidex/protocol';
import { errMsg } from '../../errors.js';
import type { HistoryPersistence } from '../../HistoryPersistence.js';
import { repositoryHome } from '../../repositoryHome.js';
import type { SessionFileChange } from '../../sessionFileCache.js';
import { isHidden } from '../../sidebar/chatOrganization.js';
import { ownChats } from '../typedIn.js';
import { failingPullRequestTasks } from './pullRequestTasks.js';
import { recentCommits } from './recentCommits.js';
import { shortTitle } from './readChatTasks.js';
import { holdsKey } from './taskSignals.js';
import { confidenceInWritten, taskKey, type OpenTask, type WrittenTask } from './reconcileTasks.js';
import { SuggestedTaskStore } from './SuggestedTaskStore.js';
import type { TaskSuggester, WrittenBrief } from './taskTools.js';
import { coverage, sameTask, termsOf, wordsOf } from './taskWords.js';

type TaskHistory = Partial<
  Pick<HistoryPersistence, 'revision' | 'openTasks' | 'forgetTasks' | 'reconcileSessionFilePaths'>
>;

export interface SuggestedTasksHost {
  emit: (event: SuggestionsEvent) => void;
  /** Suggested tasks are on, and the user has not left this repository out. */
  wants: (workspace: string) => boolean;
  history: () => TaskHistory;
  whenHistoryKnown: () => Promise<void>;
  chats: () => SessionSummary[];
  chat: (appSessionId: string) => SessionSummary | undefined;
  organization: (appSessionId: string) => ChatOrganization | undefined;
  /** DROIDEX ran the chat for the user themselves, not for a Project or another chat. */
  isOwnChat: (chat: SessionSummary) => boolean;
  pullRequests: () => PrWatch[];
  liveSessionFile: (providerSessionId: string) => string | undefined;
}

const SHOWN = 3;
const SHOWN_TO_BOT = 5;
/** Bot's panel shows every repository's tasks, but reads only those the user was in last. */
const READ_FOR_BOT = 3;
const DAY = 24 * 60 * 60 * 1_000;
/** Work nobody went back to for this long is no longer the next thing to do. */
export const LOOK_BACK = 45 * DAY;
/** A commit made in a terminal changes nothing here, so a reading goes stale by itself too. */
const FRESH_FOR = 60 * 1_000;

/** The repository a folder belongs to, whichever worktree it is in. */
export function workspaceOf(cwd: string): string {
  try {
    return repositoryHome(cwd);
  } catch {
    // The folder went away while it was looked at.
    return cwd;
  }
}

/** The first few, from as many chats as there are: one with ten leftovers does not crowd out the rest. */
export function topTasks<Task>(
  tasks: readonly Task[],
  chatOf: (task: Task) => string,
  shown = SHOWN,
): Task[] {
  const firstOfEachChat = new Map<string, Task>();
  for (const task of tasks)
    if (!firstOfEachChat.has(chatOf(task))) firstOfEachChat.set(chatOf(task), task);
  return [...new Set([...firstOfEachChat.values(), ...tasks])].slice(0, shown);
}

/** An idea the user saw on this many days, and started something else each time, is not wanted. */
const PASSED_OVER_FOR = 5;

// A brief sent with a few words changed is still that brief.
const SENT_AS_WRITTEN = 0.75;

// What a brief says to the next agent when the chat it was sent in broke off.
const BROKE_OFF =
  'An earlier chat began this and stopped on an error, so part of it may be there already. Check its branch and changes first, then finish what is left.';

/**
 * Suggested tasks: what agents wrote up for the user to start, ideas of the
 * user's that `IdeaReader` wrote up, and chats that broke off, across every
 * harness and worktree of a repository. It reads when a new chat opens and when
 * a turn ends in a repository already read, and never on a timer.
 */
export class SuggestedTasks implements TaskSuggester {
  private openedStore?: SuggestedTaskStore;
  // The folders new chat screens asked for, each with its repository.
  private readonly asked = new Map<string, string>();
  private isAskedForBot = false;
  /** What Bot's panel was sent last. A pull request's news often leaves it as it is. */
  private shownToBot: BotSuggestedTask[] | undefined;
  private readonly lastRead = new Map<string, { revision: number | undefined; at: number }>();
  private readonly due = new Set<string>();
  private reading: string | null = null;
  // Moves when found tasks are forgotten, so a reading begun before is thrown away.
  private era = 0;
  // Open chats whose last turn the index has not seen: it reads them when they close.
  private readonly unindexed = new Map<string, { workspace: string; change: SessionFileChange }>();
  private closed = false;

  constructor(private readonly host: SuggestedTasksHost) {}

  /** What was found last time shows at once, and is brought up to date behind it. */
  show(cwd: string): void {
    const workspace = workspaceOf(cwd);
    this.asked.set(cwd, workspace);
    this.publishTo(workspace);
    if (!this.isFresh(workspace)) this.read(workspace);
  }

  /** The same for Bot's panel, over every repository. */
  showForBot(): void {
    this.isAskedForBot = true;
    this.shownToBot = undefined;
    this.publishForBot();
    const folders = new Set(ownChats(this.host, Date.now() - LOOK_BACK).map(({ cwd }) => cwd));
    const recent = new Set<string>();
    for (const cwd of folders) {
      if (recent.size === READ_FOR_BOT) break;
      const workspace = cwd && workspaceOf(cwd);
      if (workspace && this.host.wants(workspace)) recent.add(workspace);
    }
    for (const workspace of recent) if (!this.isFresh(workspace)) this.read(workspace);
  }

  suggest(
    appSessionId: string,
    { title, prompt }: WrittenBrief,
    folder = this.host.chat(appSessionId)?.cwd,
  ): object {
    const workspace = this.wantedWorkspace(folder);
    const terms = termsOf(title);
    if (terms.length < 2) throw new Error('title: name the work in a few words.');
    if (holdsKey(prompt) || holdsKey(title))
      throw new Error('This holds what looks like a key. Leave it out and say where it is kept.');
    if (this.store.hiddenIn(workspace)({ key: taskKey(terms), terms }))
      throw new Error('The user chose not to be suggested this again.');
    this.store.write(workspace, {
      title,
      prompt,
      chat: appSessionId,
      ts: Date.now(),
      said: null,
      saidAt: null,
    });
    this.publish(workspace);
    return { suggested: title };
  }

  withdraw(
    appSessionId: string,
    title: string,
    folder = this.host.chat(appSessionId)?.cwd,
  ): object {
    const workspace = this.wantedWorkspace(folder);
    if (!this.store.withdraw(workspace, title))
      throw new Error('No suggested task has that title.');
    this.publish(workspace);
    return { withdrawn: title };
  }

  /**
   * The user opened a chat with this prompt. True when it is a brief, which that
   * chat then has: it is open again only if the chat breaks off.
   */
  started(appSessionId: string, prompt: string): boolean {
    const cwd = this.host.chat(appSessionId)?.cwd;
    if (!cwd) return false;
    const workspace = workspaceOf(cwd);
    const saidTerms = new Set(termsOf(prompt));
    const said = wordsOf(prompt);
    const briefs = [
      ...this.store.writtenTasks(workspace),
      ...this.store.sentBriefs(workspace).values(),
    ];
    const alike = briefs
      .filter((task) => coverage(termsOf(task.prompt), saidTerms) >= SENT_AS_WRITTEN)
      // Two briefs can differ in one small word, so the closest is told by all of them, both ways.
      .map((brief) => {
        const words = wordsOf(brief.prompt);
        const likeness = coverage(words, new Set(said)) * coverage(said, new Set(words));
        return { brief, likeness };
      })
      .sort((left, right) => right.likeness - left.likeness);
    const sent = alike.at(0);
    if (!sent) {
      if (!this.host.wants(workspace)) return false;
      const shown = this.best(workspace).map(({ key }) => key);
      this.store.passOver(workspace, shown, new Date().toDateString(), PASSED_OVER_FOR);
      this.publish(workspace);
      return false;
    }
    this.store.withdraw(workspace, sent.brief.title);
    this.store.rememberSent(workspace, appSessionId, sent.brief);
    this.publish(workspace);
    return true;
  }

  /** Every brief and idea that stands there and is not hidden. An archived chat's still does; a deleted one's goes with it. */
  standing(workspace: string): WrittenTask[] {
    const now = Date.now();
    const isHiddenTask = this.store.hiddenIn(workspace);
    return this.store
      .writtenTasks(workspace)
      .filter(
        ({ key, title, chat, ts, saidAt }) =>
          now - (saidAt ?? ts) < LOOK_BACK &&
          this.isKept(chat) &&
          !isHiddenTask({ key, terms: termsOf(title) }),
      );
  }

  /** Something the user said they want, to be written up once it has waited. */
  addIdea(workspace: string, idea: { title: string; said: string; saidAt: number; chat: string }) {
    const terms = termsOf(idea.title);
    const isKnown = this.standing(workspace).some(({ title }) => sameTask(termsOf(title), terms));
    if (terms.length === 0 || isKnown) return;
    if (this.store.hiddenIn(workspace)({ key: taskKey(terms), terms })) return;
    this.store.write(workspace, { ...idea, prompt: '', ts: idea.saidAt });
  }

  writeUp(workspace: string, idea: WrittenTask, prompt: string): void {
    this.store.write(workspace, { ...idea, prompt, ts: Date.now() });
    this.publish(workspace);
  }

  /** These were found finished or called off, as they stood then. */
  settle(workspace: string, keys: readonly string[], asOf: number): void {
    this.store.settle(workspace, keys, asOf);
    this.publish(workspace);
  }

  chatsOpenedWithBrief(): Set<string> {
    return this.store.chatsOpenedWithBrief();
  }

  ideaReading(workspace: string): { finishedAt: number; readTo: number } {
    return this.store.ideaReading(workspace);
  }

  saveIdeaReading(workspace: string, change: { finishedAt?: number; readTo?: number }): void {
    this.store.saveIdeaReading(workspace, change);
  }

  private wantedWorkspace(cwd: string | undefined): string {
    const workspace = cwd && workspaceOf(cwd);
    if (!workspace || !this.host.wants(workspace))
      throw new Error('The user wants no suggested tasks here.');
    return workspace;
  }

  turnEnded({ cwd }: SessionSummary, providerSessionId: string): void {
    const workspace = cwd && workspaceOf(cwd);
    if (!workspace || !this.host.wants(workspace)) return;
    const path = this.host.liveSessionFile(providerSessionId);
    if (path)
      this.unindexed.set(providerSessionId, { workspace, change: { providerSessionId, path } });
    if (this.lastRead.has(workspace) || this.reading === workspace) this.read(workspace);
  }

  /** A watched pull request's checks may have passed. */
  pullRequestsChanged(): void {
    for (const workspace of new Set(this.asked.values())) this.publishTo(workspace);
    this.publishForBot();
  }

  /** Drops everything found. A new chat screen or Bot's panel on show asks again. */
  forget(): void {
    this.era += 1;
    this.asked.clear();
    this.isAskedForBot = false;
    this.lastRead.clear();
    this.store.forgetOpenTasks();
  }

  /** For good, until the user restores it. Also what Bot was handed, until the message is taken back. */
  hide(cwd: string, key: string): void {
    const task = this.find(cwd, key);
    if (!task) return;
    const workspace = workspaceOf(cwd);
    this.store.hide(workspace, task);
    this.publish(workspace);
    this.listHidden();
  }

  find(cwd: string, key: string): OpenTask | undefined {
    return this.found(workspaceOf(cwd)).find((task) => task.key === key);
  }

  /** Any folder of the repository will do. */
  restore(cwd: string, key: string): void {
    const workspace = workspaceOf(cwd);
    this.store.restore(workspace, key);
    this.publish(workspace);
    this.listHidden();
  }

  listHidden(): void {
    this.host.emit({ type: 'suggestions.hidden', tasks: this.store.hiddenTasks() });
  }

  /** Forgets what agents wrote, what the user hid, and what each chat was found to say. */
  async clearRecords(): Promise<void> {
    this.store.forgetWritten();
    this.store.forgetHidden();
    this.listHidden();
    await this.host.history().forgetTasks?.();
  }

  close(): void {
    this.closed = true;
    this.openedStore?.close();
  }

  private get store(): SuggestedTaskStore {
    this.openedStore ??= new SuggestedTaskStore();
    return this.openedStore;
  }

  private publish(workspace: string): void {
    this.publishTo(workspace);
    this.publishForBot();
  }

  /** To the new chat screens in this repository. */
  private publishTo(workspace: string): void {
    const folders = [...this.asked].filter(([, asked]) => asked === workspace);
    if (folders.length === 0 || this.closed) return;
    const tasks = this.host.wants(workspace) ? this.best(workspace) : [];
    for (const [cwd] of folders) this.host.emit({ type: 'suggestions.tasks', cwd, tasks });
  }

  private publishForBot(): void {
    if (!this.isAskedForBot || this.closed) return;
    const tasks = this.workspacesWithTasks()
      .flatMap((workspace) => this.visible(workspace).map((found) => ({ ...found, workspace })))
      .sort((left, right) => right.confidence - left.confidence);
    const best = topTasks(tasks, ({ task }) => task.sources[0].appSessionId, SHOWN_TO_BOT);
    const shown = best.map(({ task, workspace }): BotSuggestedTask => ({ ...task, workspace }));
    if (isDeepStrictEqual(shown, this.shownToBot)) return;
    this.shownToBot = shown;
    this.host.emit({ type: 'suggestions.botTasks', tasks: shown });
  }

  /** Those not skipped whose folder is still there. */
  private workspacesWithTasks(): string[] {
    const followed = this.host
      .pullRequests()
      .flatMap(({ chats }) => chats.flatMap((chat) => this.host.chat(chat)?.cwd ?? []));
    const workspaces = new Set([...this.store.workspaces(), ...followed.map(workspaceOf)]);
    return [...workspaces].filter(
      (workspace) => this.host.wants(workspace) && existsSync(workspace),
    );
  }

  private best(workspace: string): SuggestedTask[] {
    const tasks = this.visible(workspace).map(({ task }) => task);
    return topTasks(tasks, ({ sources }) => sources[0].appSessionId);
  }

  /** What is open and not hidden, best first, as it is shown. */
  private visible(workspace: string): { task: SuggestedTask; confidence: number }[] {
    const isHiddenTask = this.store.hiddenIn(workspace);
    return this.found(workspace).flatMap((task) => {
      const [first, ...others] = task.sources.map((source) =>
        task.kind === 'deferred' ? this.sourceOf(source) : this.visibleSource(workspace, source),
      );
      // The first chat names the task, so nothing is left of it once that chat is gone.
      if (!first || isHiddenTask(task)) return [];
      const sources = [first, ...others.filter((source) => source !== undefined)];
      const { key, kind, title, quote, prompt, saidBy, left, updatedAt, confidence } = task;
      const shown = { key, kind, title, quote, prompt, saidBy, done: [], left, sources, updatedAt };
      return [{ task: shown, confidence }];
    });
  }

  /** Everything open in the repository, best first. */
  private found(workspace: string): OpenTask[] {
    const now = Date.now();
    const failing = failingPullRequestTasks(this.host.pullRequests(), now, (appSessionId) => {
      const chat = this.host.chat(appSessionId);
      return !!chat?.cwd && workspaceOf(chat.cwd) === workspace;
    });
    const written = this.standing(workspace)
      .filter(({ prompt }) => prompt)
      .map((task) => openBrief(task, now));
    const opened = this.store.chatsOpenedWithBrief();
    const sent = this.store.sentBriefs(workspace);
    // The brief says all that a chat's name does, and more.
    const others = this.store
      .openTasks(workspace)
      .filter((task) => !written.some((brief) => sameTask(brief.terms, task.terms)))
      .flatMap((task) => {
        const [{ chat }] = task.sources;
        const brief = sent.get(chat);
        if (brief) return { ...task, prompt: `${brief.prompt}\n\n${BROKE_OFF}` };
        // Its brief was sent again since the last reading, and is another chat's now.
        return opened.has(chat) ? [] : task;
      });
    return [...failing, ...written, ...others].sort(
      (left, right) => right.confidence - left.confidence,
    );
  }

  private isKept(appSessionId: string): boolean {
    return (
      this.host.chat(appSessionId) !== undefined &&
      this.host.organization(appSessionId)?.deletedAt === undefined
    );
  }

  private visibleSource(
    workspace: string,
    source: OpenTask['sources'][number],
  ): SuggestedTaskSource | undefined {
    const chat = this.host.chat(source.chat);
    // A chat can move to another repository after it was read.
    if (!chat?.cwd || workspaceOf(chat.cwd) !== workspace) return undefined;
    return isHidden(this.host.organization(source.chat)) ? undefined : this.sourceOf(source);
  }

  /** A brief stands on its own, so it stays when its chat is archived or its worktree is gone. */
  private sourceOf({
    chat: appSessionId,
    turnId,
    ts,
  }: OpenTask['sources'][number]): SuggestedTaskSource | undefined {
    const chat = this.host.chat(appSessionId);
    if (!chat) return undefined;
    const organization = this.host.organization(appSessionId);
    return {
      appSessionId,
      title: shortTitle(organization?.displayTitle ?? chat.title),
      turnId,
      ts,
    };
  }

  private isFresh(workspace: string): boolean {
    const last = this.lastRead.get(workspace);
    return (
      last !== undefined &&
      last.revision === this.host.history().revision &&
      Date.now() - last.at < FRESH_FOR &&
      this.unindexedIn(workspace).length === 0
    );
  }

  /** Reads repositories one at a time; one asked for again while it is read is read once more. */
  private read(workspace: string): void {
    this.due.add(workspace);
    if (this.reading === null) void this.readDue();
  }

  private async readDue(): Promise<void> {
    for (const workspace of this.due) {
      this.due.delete(workspace);
      this.reading = workspace;
      try {
        await this.readWorkspace(workspace);
      } catch (error) {
        if (!this.closed) console.error(`Could not read suggested tasks: ${errMsg(error)}`);
      }
    }
    this.reading = null;
  }

  private async readWorkspace(workspace: string): Promise<void> {
    const history = this.host.history();
    const { era } = this;
    const isWanted = () => !this.closed && this.era === era && this.host.wants(workspace);
    if (!isWanted() || !history.openTasks) return;
    await this.host.whenHistoryKnown();
    if (!isWanted()) return;
    await this.indexOpenChats(workspace);
    const now = Date.now();
    const { revision } = history;
    const request = {
      now,
      chats: this.chatsOf(workspace, now),
      commits: await recentCommits(workspace, now - LOOK_BACK),
      written: this.store
        .writtenTasks(workspace)
        .map(({ key, title, chat, ts }) => ({ key, title, chat, ts })),
    };
    for (;;) {
      if (!isWanted()) return;
      const reply = await history.openTasks(request);
      if (reply?.pending) continue;
      if (!reply || !isWanted()) return;
      this.store.saveOpenTasks(workspace, reply.tasks);
      this.store.settle(workspace, reply.settled, now);
      this.lastRead.set(workspace, { revision, at: now });
      this.publish(workspace);
      return;
    }
  }

  private async indexOpenChats(workspace: string): Promise<void> {
    const waiting = this.unindexedIn(workspace);
    if (waiting.length === 0) return;
    await this.host.history().reconcileSessionFilePaths?.(waiting.map(({ change }) => change));
    for (const chat of waiting)
      if (this.unindexed.get(chat.change.providerSessionId) === chat)
        this.unindexed.delete(chat.change.providerSessionId);
  }

  private unindexedIn(workspace: string) {
    return [...this.unindexed.values()].filter((chat) => chat.workspace === workspace);
  }

  // Any chat can show that work was finished. Only the user's own, still in
  // the sidebar and not running now, can say what is open.
  private chatsOf(workspace: string, now: number) {
    const homes = new Map<string, string>();
    const homeOf = (cwd: string): string => {
      const home = homes.get(cwd) ?? workspaceOf(cwd);
      homes.set(cwd, home);
      return home;
    };
    const opened = this.store.chatsOpenedWithBrief();
    const sent = this.store.sentBriefs(workspace);
    return this.host
      .chats()
      .filter(
        (chat) => chat.cwd && now - chat.updatedAt < LOOK_BACK && homeOf(chat.cwd) === workspace,
      )
      .map((chat) => {
        const { appSessionId, streaming } = chat;
        const isOwn = this.host.isOwnChat(chat);
        const openedWithBrief = opened.has(appSessionId);
        const brief = sent.get(appSessionId);
        const mayNameTasks =
          isOwn &&
          !streaming &&
          !isHidden(this.host.organization(appSessionId)) &&
          (!openedWithBrief || brief !== undefined);
        // Commits and later messages name the work, not the words its brief opens with.
        const title = brief?.title ?? chat.title;
        return { appSessionId, title, isOwn, mayNameTasks, openedWithBrief };
      });
  }
}

const openBrief = (task: WrittenTask, now: number): OpenTask => ({
  key: task.key,
  terms: termsOf(task.title),
  kind: 'deferred',
  title: task.title,
  quote: task.said ?? '',
  prompt: task.prompt,
  saidBy: task.said === null ? 'agent' : 'user',
  left: [],
  sources: [{ chat: task.chat, ts: task.saidAt ?? task.ts }],
  updatedAt: task.ts,
  confidence: confidenceInWritten(task, now),
});
