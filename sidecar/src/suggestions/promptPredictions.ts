import type { LastGuess } from '@droidex/protocol';

// Arrowing down the sidebar passes over chats the user is not opening.
const ARRIVED_AFTER_MS = 300;
// A guess later than this meets someone who is already typing.
const LONGEST_WAIT_MS = 30_000;
// Longer than one line of the composer is not a guess at a prompt.
const LONGEST_TEXT = 120;

/** One that failed says why, if it knows. */
type FailedGuess = Pick<LastGuess, 'reason'> & { outcome: 'failed' };

export type Guess = (signal: AbortSignal) => Promise<readonly string[] | FailedGuess | undefined>;

export interface PromptPredictionsDependencies {
  /** The chats the user has in front of them with an empty composer. */
  inFront: () => readonly string[];
  /** For a last reply this was not told of, if it may have a guess. */
  readBack: (appSessionId: string) => Guess | undefined;
  /** The likeliest first. None takes back what the chat shows. */
  publish: (appSessionId: string, predictions: readonly string[]) => void;
  /** Every guess that was asked for ends once. */
  ended: (guess: LastGuess) => void;
}

interface LastReply {
  ask: Guess;
  stale: AbortController;
  progress: 'unseen' | 'asked';
  shown?: readonly string[];
}

const unseen = (ask: Guess): LastReply => ({
  ask,
  stale: new AbortController(),
  progress: 'unseen',
});

/**
 * What the user may send next, asked for at most once per reply and only when
 * they have the chat in front of them: as the reply arrives, or once they come
 * to it. A reply they never look at costs nothing.
 */
export class PromptPredictions {
  // Each chat's last reply. Null is one the user dismissed, or one that a newer turn replaces.
  private readonly replies = new Map<string, LastReply | null>();
  private arriving?: NodeJS.Timeout;

  constructor(private readonly dependencies: PromptPredictionsDependencies) {}

  /** Without a way to guess now, one may still be found once a setting changes. */
  async turnAnswered(appSessionId: string, ask: Guess | undefined): Promise<void> {
    this.forget(appSessionId);
    if (!ask) return;
    this.replies.set(appSessionId, unseen(ask));
    await this.guess(appSessionId);
  }

  /** Its last reply is over, so the next one may have a guess of its own. */
  forget(appSessionId: string): void {
    this.drop(appSessionId);
    this.replies.delete(appSessionId);
  }

  /** The user came to a chat or left one, or emptied its composer. */
  inFrontChanged(): void {
    clearTimeout(this.arriving);
    this.arriving = setTimeout(() => {
      for (const appSessionId of this.dependencies.inFront()) this.lookAt(appSessionId);
    }, ARRIVED_AFTER_MS);
    this.arriving.unref();
  }

  /** The chat may have a new last reply. */
  lookAt(appSessionId: string): void {
    if (!this.dependencies.inFront().includes(appSessionId)) return;
    const ask = !this.replies.has(appSessionId) && this.dependencies.readBack(appSessionId);
    if (ask) this.replies.set(appSessionId, unseen(ask));
    void this.guess(appSessionId);
  }

  // Once asked it is paid for, so it is kept for a user who leaves meanwhile.
  private async guess(appSessionId: string): Promise<void> {
    const reply = this.replies.get(appSessionId);
    if (reply?.progress !== 'unseen' || !this.dependencies.inFront().includes(appSessionId)) return;
    reply.progress = 'asked';
    const askedAt = Date.now();
    const signal = AbortSignal.any([reply.stale.signal, AbortSignal.timeout(LONGEST_WAIT_MS)]);
    const answer = await reply.ask(signal);
    if (reply.stale.signal.aborted) this.dependencies.ended({ askedAt, outcome: 'dropped' });
    else if (signal.aborted) this.dependencies.ended({ askedAt, outcome: 'late' });
    else if (answer && 'outcome' in answer) this.dependencies.ended({ askedAt, ...answer });
    else {
      const texts = answer?.map((text) => text.trim()).filter(Boolean) ?? [];
      const fitting = texts.filter(({ length }) => length <= LONGEST_TEXT);
      if (fitting.length > 0) {
        reply.shown = fitting;
        this.dependencies.publish(appSessionId, fitting);
        this.dependencies.ended({ askedAt, outcome: 'shown' });
        return;
      }
      this.dependencies.ended({ askedAt, outcome: texts.length > 0 ? 'tooLong' : 'nothing' });
    }
  }

  /** A window that connects makes every window forget what it showed. */
  showAgain(): void {
    for (const [appSessionId, reply] of this.replies)
      if (reply?.shown) this.dependencies.publish(appSessionId, reply.shown);
  }

  drop(appSessionId: string): void {
    const reply = this.replies.get(appSessionId);
    this.replies.set(appSessionId, null);
    if (!reply) return;
    reply.stale.abort();
    if (reply.shown) this.dependencies.publish(appSessionId, []);
  }

  /** Every last reply may be guessed at afresh, but for the dismissed ones. */
  startOver(): void {
    for (const [appSessionId, reply] of this.replies) {
      if (reply) this.forget(appSessionId);
    }
    this.inFrontChanged();
  }
}
