import type { LastGuess } from '@droidex/protocol';

// Arrowing down the sidebar passes over chats the user is not opening.
const ARRIVED_AFTER_MS = 300;
// A guess later than this meets someone who is already typing.
const LONGEST_WAIT_MS = 30_000;
// Longer than one line of the composer is not a guess at a prompt.
const LONGEST_TEXT = 120;

/** One that failed says why, if it knows. */
type FailedGuess = Pick<LastGuess, 'reason'> & { outcome: 'failed' };

export type Guess = (signal: AbortSignal) => Promise<string | FailedGuess | undefined>;

export interface PromptPredictionsDependencies {
  /** The user has this chat in front of them. */
  isInFront: (appSessionId: string) => boolean;
  /** Null takes back what the chat shows. */
  publish: (appSessionId: string, prediction: string | null) => void;
  /** Every guess that was asked for ends once. */
  ended: (guess: LastGuess) => void;
}

interface AnsweredTurn {
  ask: Guess;
  stale: AbortController;
  progress: 'unseen' | 'asked';
  shown?: string;
}

/**
 * What the user may send next, asked for at most once per answered turn and
 * only when they have the chat in front of them: as the reply arrives, or once
 * they come to it. A turn they never look at costs nothing.
 */
export class PromptPredictions {
  // Each chat's last turn, until it is stale or its guess came to nothing.
  private readonly turns = new Map<string, AnsweredTurn>();
  private arriving?: NodeJS.Timeout;

  constructor(private readonly dependencies: PromptPredictionsDependencies) {}

  async turnAnswered(appSessionId: string, ask: Guess): Promise<void> {
    this.drop(appSessionId);
    this.turns.set(appSessionId, { ask, stale: new AbortController(), progress: 'unseen' });
    await this.guess(appSessionId);
  }

  /** The user came to a chat or left one. */
  inFrontChanged(): void {
    clearTimeout(this.arriving);
    this.arriving = setTimeout(() => {
      for (const appSessionId of this.turns.keys()) void this.guess(appSessionId);
    }, ARRIVED_AFTER_MS);
    this.arriving.unref();
  }

  // Once asked it is paid for, so it is kept for a user who leaves meanwhile.
  private async guess(appSessionId: string): Promise<void> {
    const turn = this.turns.get(appSessionId);
    if (turn?.progress !== 'unseen' || !this.dependencies.isInFront(appSessionId)) return;
    turn.progress = 'asked';
    const askedAt = Date.now();
    const signal = AbortSignal.any([turn.stale.signal, AbortSignal.timeout(LONGEST_WAIT_MS)]);
    const answer = await turn.ask(signal);
    const isStale = turn.stale.signal.aborted;
    if (isStale) this.dependencies.ended({ askedAt, outcome: 'dropped' });
    else if (signal.aborted) this.dependencies.ended({ askedAt, outcome: 'late' });
    else if (typeof answer === 'object') this.dependencies.ended({ askedAt, ...answer });
    else {
      const text = answer?.trim();
      if (text && text.length <= LONGEST_TEXT) {
        turn.shown = text;
        this.dependencies.publish(appSessionId, text);
        this.dependencies.ended({ askedAt, outcome: 'shown' });
        return;
      }
      this.dependencies.ended({ askedAt, outcome: text ? 'tooLong' : 'nothing' });
    }
    // The chat may be on a newer turn by now.
    if (!isStale) this.turns.delete(appSessionId);
  }

  /** A window that connects makes every window forget what it showed. */
  showAgain(): void {
    for (const [appSessionId, { shown }] of this.turns)
      if (shown) this.dependencies.publish(appSessionId, shown);
  }

  drop(appSessionId: string): void {
    const turn = this.turns.get(appSessionId);
    if (!turn) return;
    this.turns.delete(appSessionId);
    turn.stale.abort();
    if (turn.shown) this.dependencies.publish(appSessionId, null);
  }

  dropAll(): void {
    for (const appSessionId of [...this.turns.keys()]) this.drop(appSessionId);
  }
}
