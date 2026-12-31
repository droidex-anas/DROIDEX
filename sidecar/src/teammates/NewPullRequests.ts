import { teammateOf, type PrWatch, type SessionSummary, type Teammate } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { SessionManager } from '../SessionManager.js';

/** Asks the teammates that look at new pull requests, once the turn that opened one has ended. */
export class NewPullRequests {
  private readonly followed = new Map<
    string,
    { pr: Promise<PrWatch | undefined>; handoffs: number }[]
  >();

  constructor(
    private readonly manager: () => Pick<
      SessionManager,
      'chatGeneration' | 'sidebarSessions' | 'teammateAsks' | 'teammates' | 'timeline'
    >,
  ) {}

  /** `pr` is undefined for one the chat already followed, so no teammate is asked about it twice. */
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
    const { teammates, teammateAsks } = manager;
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
            onPullRequest &&
            id !== opener &&
            !teammateAsks.isAskedAbout(chat.appSessionId, id, pr.prNumber),
        );
      await Promise.all(
        wanted.map((teammate) => this.ask(chat.appSessionId, pr, teammate, entry.handoffs, isOpen)),
      );
    }
  }

  private async ask(
    appSessionId: string,
    pr: PrWatch,
    teammate: Teammate,
    handoffs: number,
    isOpen: () => boolean,
  ): Promise<void> {
    try {
      const { sidebarSessions } = this.manager();
      await sidebarSessions.askAboutPullRequest(appSessionId, teammate, pr.prUrl, handoffs);
    } catch (error) {
      if (!isOpen()) return;
      this.manager().timeline.appendError(
        appSessionId,
        `${teammate.name} could not be asked about pull request #${String(pr.prNumber)}: ${errMsg(error)}`,
      );
    }
  }
}
