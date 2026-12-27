import { isDeepStrictEqual } from 'node:util';
import type { Automation, BotSuggestedTask } from '@droidex/protocol';
import { errMsg } from '../../errors.js';
import { git } from '../../gitWorktrees.js';
import { canonicalRemoteRepo } from '../../pullRequests/prRepo.js';
import { ghRunner, type GhRunner } from '../../pullRequests/prSnapshot.js';
import {
  LOOK_BACK,
  workspaceOf,
  type SuggestedTasks,
  type SuggestedTasksHost,
} from '../tasks/SuggestedTasks.js';
import { ownChats } from '../typedIn.js';
import { findingsOnGitHub, GITHUB_KEYS, type Finding } from './findings.js';
import {
  AUTOMATIONS_KEY,
  failedAutomations,
  finishedWorktrees,
  WORKTREES_KEY,
} from './findingsOnMac.js';
import { readRepositoryState } from './repositoryState.js';

export interface BotTasksHost extends Pick<
  SuggestedTasksHost,
  'emit' | 'wants' | 'chats' | 'organization' | 'isOwnChat' | 'pullRequests'
> {
  automations: () => Promise<Automation[]>;
}

const SHOWN = 5;
/** Those with a failed automation, then the ones the user was in last. Each is a request to GitHub. */
const REPOSITORIES = 5;
const FRESH_FOR = 4 * 60 * 1_000;
/** A worktree someone worked in this lately may still be needed. */
const IN_USE = 3 * 24 * 60 * 60 * 1_000;
/** Where a brief Bot wrote stands among what was found. */
const WRITTEN_WEIGHT = 62;

/** A task as Bot is given it. */
export interface TaskForBot {
  task: BotSuggestedTask;
  brief: string;
  /** Bot wrote it, rather than DROIDEX. */
  isOwn: boolean;
}

interface Shown extends TaskForBot {
  weight: number;
  items: string[];
}

/** By key, each kind that was looked for. Undefined is one that nothing has now. */
type Findings = Map<string, Finding | undefined>;

interface Repository {
  readAt: number;
  findings: Findings;
}

/**
 * What Bot could take on: trouble and chores DROIDEX finds on GitHub and on
 * this Mac, and what Bot wrote down itself. Work a chat left open is not here,
 * because its own repository suggests that. It uses no model, and looks only
 * while Bot's chat is open.
 */
export class BotTasks {
  private readonly repositories = new Map<string, Repository>();
  private isAsked = false;
  /** What windows were sent last. Most news leaves it as it is. */
  private lastSent: BotSuggestedTask[] | undefined;
  private looking: Promise<void> | undefined;
  /** Pull requests that Bot already follows to the end. */
  private followed: ReadonlySet<string> = new Set();

  constructor(
    private readonly host: BotTasksHost,
    private readonly tasks: SuggestedTasks,
    private readonly gh: GhRunner = ghRunner(),
  ) {}

  /** What was found last shows at once, and settles once it has looked again. A window asks every few minutes. */
  show(): Promise<void> {
    this.isAsked = true;
    this.lastSent = undefined;
    this.publish();
    this.tasks.readForBot();
    this.looking ??= this.look()
      .catch((error: unknown) => {
        console.error(`Could not look for Bot's tasks: ${errMsg(error)}`);
      })
      .finally(() => {
        this.looking = undefined;
      });
    return this.looking;
  }

  find(workspace: string, key: string): Shown | undefined {
    return this.shown().find(({ task }) => task.workspace === workspace && task.key === key);
  }

  /** Until what it is about was put right, and comes up again. False when it is no task of Bot's. */
  hide(workspace: string, key: string): boolean {
    const found = this.find(workspace, key);
    if (!found) return false;
    if (found.isOwn) this.tasks.hide(workspace, key);
    else {
      this.tasks.store.passOn(workspace, found.task, found.items);
      this.tasks.listHidden();
      this.publish();
    }
    return true;
  }

  restore(workspace: string, key: string): void {
    this.tasks.restore(workspace, key);
  }

  /** The pull requests Bot has in hand, by address. */
  follows(urls: ReadonlySet<string>): void {
    if (isDeepStrictEqual(urls, this.followed)) return;
    this.followed = urls;
    this.publish();
  }

  forget(): void {
    this.isAsked = false;
    this.repositories.clear();
  }

  publish(): void {
    if (!this.isAsked) return;
    const tasks = this.shown()
      .sort((left, right) => right.weight - left.weight)
      .slice(0, SHOWN)
      .map(({ task }) => task);
    if (isDeepStrictEqual(tasks, this.lastSent)) return;
    this.lastSent = tasks;
    this.host.emit({ type: 'suggestions.botTasks', tasks });
  }

  private shown(): Shown[] {
    const inHand = this.inHand();
    const found = [...this.repositories].flatMap(([workspace, { findings }]) => {
      if (!this.host.wants(workspace)) return [];
      return [...findings.values()].flatMap((finding) =>
        finding ? this.shownFinding(workspace, finding, inHand) : [],
      );
    });
    const written = this.tasks.writtenByBot().map(
      ({ workspace, task: { key, title, prompt, ts, outline } }): Shown => ({
        task: {
          workspace,
          key,
          kind: 'brief',
          title,
          why: 'Noted during its own work',
          isUrgent: false,
          ...(outline && { outline }),
          sources: [],
          notedAt: ts,
        },
        brief: prompt,
        isOwn: true,
        weight: WRITTEN_WEIGHT,
        items: [],
      }),
    );
    return [...found, ...written];
  }

  private shownFinding(workspace: string, finding: Finding, inHand: ReadonlySet<string>): Shown[] {
    const { key, kind, weight, isUrgent } = finding;
    const passedOn = this.tasks.store.passedOn(workspace, key);
    const items = finding.items.filter((item) => !passedOn.has(item) && !inHand.has(item));
    if (items.length === 0) return [];
    const { title, why, brief, outline, sources } = finding.describe(items);
    const task = { workspace, key, kind, title, why, isUrgent, outline, sources };
    return [{ task, brief, isOwn: false, weight, items }];
  }

  /** Auto-fix or Bot brings these to the end already. */
  private inHand(): Set<string> {
    const autoFixed = this.host
      .pullRequests()
      .filter(({ autoFix }) => autoFix && autoFix.status !== 'paused')
      .map(({ prUrl }) => prUrl);
    return new Set([...this.followed, ...autoFixed]);
  }

  private async look(): Promise<void> {
    const automations = await this.host.automations();
    const failing = automations.filter(({ lastRunStatus }) => lastRunStatus === 'failed');
    const folders = new Set([
      ...failing.map(({ workspaceCwd }) => workspaceCwd),
      ...ownChats(this.host, Date.now() - LOOK_BACK).map(({ cwd }) => cwd),
    ]);
    const recent = new Set<string>();
    for (const cwd of folders) {
      if (recent.size === REPOSITORIES) break;
      const workspace = cwd && workspaceOf(cwd);
      if (workspace && this.host.wants(workspace)) recent.add(workspace);
    }
    // What nobody looks at any more would show as it once was.
    for (const workspace of this.repositories.keys())
      if (!recent.has(workspace)) this.repositories.delete(workspace);
    this.publish();
    await Promise.all([...recent].map((workspace) => this.lookIn(workspace, automations)));
  }

  private async lookIn(workspace: string, automations: readonly Automation[]): Promise<void> {
    const known = this.repositories.get(workspace);
    if (known && Date.now() - known.readAt < FRESH_FOR) return;
    const findings = new Map(known?.findings);
    findings.set(
      AUTOMATIONS_KEY,
      failedAutomations(
        automations.filter(
          ({ workspaceCwd }) => workspaceCwd && workspaceOf(workspaceCwd) === workspace,
        ),
      ),
    );
    await this.lookOnGitHub(workspace, findings);
    // Turned off or skipped meanwhile.
    if (!this.isAsked || !this.host.wants(workspace)) return;
    this.repositories.set(workspace, { readAt: Date.now(), findings });
    for (const [key, finding] of findings)
      this.tasks.store.dropSettled(workspace, key, finding?.standing ?? []);
    this.publish();
  }

  /** Changes only what it could read. Without gh, signed out or offline, what was found before stands. */
  private async lookOnGitHub(workspace: string, findings: Findings): Promise<void> {
    const origin = await git(workspace, ['remote', 'get-url', 'origin']).catch(() => '');
    const repo = canonicalRemoteRepo(origin);
    const state = repo && (await readRepositoryState(this.gh, repo).catch(() => undefined));
    if (!state) return;
    const found = findingsOnGitHub(state, Date.now());
    for (const key of GITHUB_KEYS) {
      if (key === 'found:security' && !state.alerts) continue;
      findings.set(
        key,
        found.find((finding) => finding.key === key),
      );
    }
    const inUse = this.host
      .chats()
      .filter(({ updatedAt }) => Date.now() - updatedAt < IN_USE)
      .map(({ cwd }) => cwd);
    try {
      findings.set(WORKTREES_KEY, await finishedWorktrees(workspace, state.branch, inUse));
    } catch {
      // The default branch was never fetched here.
    }
  }
}
