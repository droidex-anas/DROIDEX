import { teammateOf, type PrWatch, type SessionSummary, type Teammate } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { SessionManager } from '../SessionManager.js';

/** Starts the teammates that look at new pull requests, once the turn that opened one has ended. */
export class NewPullRequests {
  private readonly followed = new Map<
    string,
    { pr: Promise<PrWatch | undefined>; handoffs: number }[]
  >();

  constructor(
    private readonly manager: () => Pick<
      SessionManager,
      'chatGeneration' | 'spawnedChats' | 'teammateAsks' | 'teammates' | 'timeline'
    >,
  ) {}

  /** `pr` is undefined for one the chat already followed, so no teammate starts on it twice. */
  opened(appSessionId: string, pr: Promise<PrWatch | undefined>): void {
    const handoffs = this.manager().teammateAsks.handoffsOf(appSessionId);
    this.followed.set(appSessionId, [...(this.followed.get(appSessionId) ?? []), { pr, handoffs }]);
  }

  closed(appSessionId: string): void {
    this.followed.delete(appSessionId);
  }

  async turnEnded(chat: SessionSummary): Promise<void> {
    const followed = this.followed.get(chat.appSessionId);
    if (!followed) return;
    this.followed.delete(chat.appSessionId);
    // A chat is paused when the user stopped its turn.
    if (chat.sessionPurpose !== 'chat' || chat.phase === 'paused') return;
    const manager = this.manager();
    const { teammates, spawnedChats } = manager;
    const generation = manager.chatGeneration(chat.appSessionId);
    // False once the chat was closed or replaced, which then hears nothing of this.
    const isOpen = () =>
      generation !== undefined && manager.chatGeneration(chat.appSessionId) === generation;
    const opener = teammateOf(chat);
    for (const entry of followed) {
      const pr = await entry.pr;
      if (!isOpen()) return;
      if (!pr || pr.isDraft) continue;
      const wanted = teammates
        .list()
        .filter(
          ({ id, onPullRequest }) =>
            onPullRequest && id !== opener && !spawnedChats.hasAtWork(chat.appSessionId, id),
        );
      await Promise.all(
        wanted.map((teammate) =>
          this.start(chat.appSessionId, pr, teammate, entry.handoffs, isOpen),
        ),
      );
    }
  }

  private async start(
    appSessionId: string,
    pr: PrWatch,
    { name }: Teammate,
    handoffs: number,
    isOpen: () => boolean,
  ): Promise<void> {
    const title = `#${String(pr.prNumber)} ${pr.title ?? 'Pull request'}`.slice(0, 120);
    const prompt = `This chat opened ${pr.prUrl}. Do your work on that pull request and give your answer here.`;
    try {
      await this.manager().spawnedChats.start(
        appSessionId,
        { title, prompt, teammate: name },
        pr.prUrl,
        handoffs,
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
