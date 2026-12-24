import type {
  ChatOrganization,
  HiddenTask,
  PrWatch,
  SessionSummary,
  SuggestedTask,
  SuggestedTaskChoice,
  SuggestedTaskSource,
  SuggestionsEvent,
} from '@droidex/protocol';
import { errMsg } from '../../errors.js';
import type { HistoryPersistence } from '../../HistoryPersistence.js';
import { repositoryHome } from '../../repositoryHome.js';
import type { SessionFileChange } from '../../sessionFileCache.js';
import { isHidden } from '../../sidebar/chatOrganization.js';
import { failingPullRequestTasks } from './pullRequestTasks.js';
import { recentCommits } from './recentCommits.js';
import { shortTitle } from './readChatTasks.js';
import type { OpenTask } from './reconcileTasks.js';
import { SuggestedTaskStore } from './SuggestedTaskStore.js';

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
  /** DROIDEX ran the chat for the user themselves, not for a Project. */
  isOwnChat: (chat: SessionSummary) => boolean;
  pullRequests: () => PrWatch[];
  liveSessionFile: (providerSessionId: string) => string | undefined;
}

const SHOWN = 3;
const DAY = 24 * 60 * 60 * 1_000;
/** Work nobody went back to for this long is no longer the next thing to do. */
const LOOK_BACK = 45 * DAY;
const NOT_NOW = 3 * DAY;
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

/**
 * Suggested tasks: the work a repository's chats leave open, across every
 * harness and worktree. It reads when a new chat opens and when a turn ends in
 * a repository already read, and never on a timer.
 */
export class SuggestedTasks {
  private openedStore?: SuggestedTaskStore;
  private shown: { cwd: string; workspace: string } | null = null;
  private readonly lastRead = new Map<string, { revision: number | undefined; at: number }>();
  private readonly due = new Set<string>();
  private reading: string | null = null;
  // Moves when data is cleared or a switch does, so a reading begun before is thrown away.
  private era = 0;
  // Open chats whose last turn the index has not seen: it reads them when they close.
  private readonly unindexed = new Map<string, { workspace: string; change: SessionFileChange }>();
  private closed = false;

  constructor(private readonly host: SuggestedTasksHost) {}

  /** What was found last time shows at once, and is brought up to date behind it. */
  show(cwd: string | null): void {
    this.shown = cwd === null ? null : { cwd, workspace: workspaceOf(cwd) };
    this.publish();
    if (this.shown && !this.isFresh(this.shown.workspace)) this.read(this.shown.workspace);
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
    this.publish();
  }

  /** The switch moved, or a repository was left out or taken back in. */
  settingsChanged(leftOut: readonly string[]): void {
    this.era += 1;
    for (const workspace of leftOut) {
      this.store.forgetOpenTasks(workspace);
      this.lastRead.delete(workspace);
    }
    this.host.emit({ type: 'suggestions.forget' });
    if (this.shown) this.show(this.shown.cwd);
  }

  hide(cwd: string, key: string, choice: SuggestedTaskChoice): void {
    const workspace = workspaceOf(cwd);
    const task = this.found(workspace).find((candidate) => candidate.key === key);
    if (!task) return;
    this.store.hide(workspace, task, choice, choice === 'snoozed' ? Date.now() + NOT_NOW : null);
    this.choicesChanged();
  }

  /** Any folder of the repository will do. */
  restore(workspace: string, key: string): void {
    this.store.restore(workspaceOf(workspace), key);
    this.choicesChanged();
  }

  hidden(): HiddenTask[] {
    return this.store.hiddenTasks(Date.now());
  }

  async clear(): Promise<void> {
    this.era += 1;
    this.store.clear();
    this.lastRead.clear();
    this.host.emit({ type: 'suggestions.forget' });
    this.choicesChanged();
    await this.host.history().forgetTasks?.();
    if (this.shown) this.show(this.shown.cwd);
  }

  close(): void {
    this.closed = true;
    this.openedStore?.close();
  }

  private get store(): SuggestedTaskStore {
    this.openedStore ??= new SuggestedTaskStore();
    return this.openedStore;
  }

  private choicesChanged(): void {
    this.publish();
    this.host.emit({ type: 'suggestions.hidden', tasks: this.hidden() });
  }

  private publish(): void {
    if (!this.shown || this.closed) return;
    const { cwd, workspace } = this.shown;
    const tasks = this.host.wants(workspace) ? this.best(workspace) : [];
    this.host.emit({ type: 'suggestions.tasks', cwd, tasks });
  }

  private best(workspace: string): SuggestedTask[] {
    const isPutAway = this.store.hiddenIn(workspace, Date.now());
    const best: SuggestedTask[] = [];
    for (const task of this.found(workspace)) {
      const [first, ...others] = task.sources.map((source) =>
        this.visibleSource(workspace, source),
      );
      // The first chat names the task, so nothing is left of it once that chat is gone.
      if (!first || isPutAway(task)) continue;
      const sources = [first, ...others.filter((source) => source !== undefined)];
      // A chat that lists ten leftovers does not take every place.
      if (best.some((other) => other.sources[0].appSessionId === first.appSessionId)) continue;
      const { key, kind, title, quote, saidBy, done, left, updatedAt } = task;
      best.push({ key, kind, title, quote, saidBy, done, left, sources, updatedAt });
      if (best.length === SHOWN) break;
    }
    return best;
  }

  /** Everything open in the repository, best first. */
  private found(workspace: string): OpenTask[] {
    const now = Date.now();
    const failing = failingPullRequestTasks(this.host.pullRequests(), now, (appSessionId) => {
      const chat = this.host.chat(appSessionId);
      return !!chat?.cwd && workspaceOf(chat.cwd) === workspace;
    });
    return [...failing, ...this.store.openTasks(workspace)].sort(
      (left, right) => right.confidence - left.confidence,
    );
  }

  private visibleSource(
    workspace: string,
    { chat: appSessionId, turnId, ts }: OpenTask['sources'][number],
  ): SuggestedTaskSource | undefined {
    const chat = this.host.chat(appSessionId);
    const organization = this.host.organization(appSessionId);
    // A chat can move to another repository after it was read.
    if (!chat?.cwd || workspaceOf(chat.cwd) !== workspace || isHidden(organization))
      return undefined;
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
    };
    for (;;) {
      if (!isWanted()) return;
      const reply = await history.openTasks(request);
      if (reply?.pending) continue;
      if (!reply || !isWanted()) return;
      this.store.saveOpenTasks(workspace, reply.tasks);
      this.lastRead.set(workspace, { revision, at: now });
      if (this.shown?.workspace === workspace) this.publish();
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
    return this.host
      .chats()
      .filter(
        (chat) => chat.cwd && now - chat.updatedAt < LOOK_BACK && homeOf(chat.cwd) === workspace,
      )
      .map((chat) => ({
        appSessionId: chat.appSessionId,
        title: chat.title,
        mayNameTasks:
          !chat.streaming &&
          !isHidden(this.host.organization(chat.appSessionId)) &&
          this.host.isOwnChat(chat),
      }));
  }
}
