import { teammateOf, type PrWatch, type SessionSummary, type Teammate } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { SessionManager } from '../SessionManager.js';

/** Starts the teammates that look at new pull requests, once the turn that opened one has ended. */
export class NewPullRequests {
  private readonly followed = new Map<string, Promise<PrWatch | undefined>[]>();

  constructor(
    private readonly manager: () => Pick<
      SessionManager,
      'chatGeneration' | 'spawnedChats' | 'teammates' | 'timeline'
    >,
  ) {}

  /** `pr` is undefined for one the chat already followed, so no teammate starts on it twice. */
  opened(appSessionId: string, pr: Promise<PrWatch | undefined>): void {
    this.followed.set(appSessionId, [...(this.followed.get(appSessionId) ?? []), pr]);
  }

  async turnEnded(chat: SessionSummary): Promise<void> {
    const followed = this.followed.get(chat.appSessionId);
    if (!followed) return;
    this.followed.delete(chat.appSessionId);
    // A teammate starts no teammate. A chat is paused when the user stopped its turn.
    if (chat.sessionPurpose !== 'chat' || teammateOf(chat) || chat.phase === 'paused') return;
    const manager = this.manager();
    const { teammates, spawnedChats } = manager;
    const generation = manager.chatGeneration(chat.appSessionId);
    // False once the chat was closed or replaced, which then hears nothing of this.
    const isOpen = () =>
      generation !== undefined && manager.chatGeneration(chat.appSessionId) === generation;
    for (const pr of await Promise.all(followed)) {
      if (!isOpen()) return;
      if (!pr || pr.isDraft) continue;
      const wanted = teammates
        .list()
        .filter(
          ({ id, onPullRequest }) =>
            onPullRequest && !spawnedChats.hasAtWork(chat.appSessionId, id),
        );
      await Promise.all(
        wanted.map((teammate) => this.start(chat.appSessionId, pr, teammate, isOpen)),
      );
    }
  }

  private async start(
    appSessionId: string,
    pr: PrWatch,
    { name }: Teammate,
    isOpen: () => boolean,
  ): Promise<void> {
    const title = `#${String(pr.prNumber)} ${pr.title ?? 'Pull request'}`.slice(0, 120);
    const prompt = `This chat opened ${pr.prUrl}. Do your work on that pull request. Give your answer here, and write nothing on GitHub unless your instructions say so.`;
    try {
      await this.manager().spawnedChats.start(
        appSessionId,
        { title, prompt, teammate: name },
        pr.prUrl,
      );
    } catch (error) {
      if (!isOpen()) return;
      this.manager().timeline.appendError(
        appSessionId,
        `${name} could not start on pull request #${String(pr.prNumber)}: ${errMsg(error)}`,
      );
    }
  }
}
