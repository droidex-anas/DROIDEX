import type { PromptPrediction } from '@droidex/protocol';

// A guess later than this meets someone who is already typing.
const LONGEST_WAIT_MS = 30_000;
// Longer than one line of the composer is not a guess at a prompt.
const LONGEST_TEXT = 120;

export type Guess = (signal: AbortSignal) => Promise<PromptPrediction | undefined>;

export interface PromptPredictionsDependencies {
  /** The switch is on, and the user has this chat in front of them. */
  wanted: (appSessionId: string) => boolean;
  /** Null takes back what the chat shows. */
  publish: (appSessionId: string, prediction: PromptPrediction | null) => void;
}

/**
 * What the user may send next, one guess per answered turn. The harness or a
 * model the user chose makes it; this decides when to ask, and takes the guess
 * back as soon as it is stale.
 */
export class PromptPredictions {
  // Chats a guess is on its way to, or shown in.
  private readonly guesses = new Map<string, { stop: AbortController; shown: boolean }>();

  constructor(private readonly dependencies: PromptPredictionsDependencies) {}

  async turnAnswered(appSessionId: string, ask: Guess | undefined): Promise<void> {
    this.drop(appSessionId);
    if (!ask || !this.dependencies.wanted(appSessionId)) return;
    const guess = { stop: new AbortController(), shown: false };
    this.guesses.set(appSessionId, guess);
    const signal = AbortSignal.any([guess.stop.signal, AbortSignal.timeout(LONGEST_WAIT_MS)]);
    const prediction = await ask(signal);
    if (this.guesses.get(appSessionId) !== guess) return;
    const text = prediction?.text.trim();
    const usable = !!text && text.length <= LONGEST_TEXT && !text.includes('\n');
    if (!prediction || !usable || signal.aborted || !this.dependencies.wanted(appSessionId)) {
      this.guesses.delete(appSessionId);
      return;
    }
    guess.shown = true;
    this.dependencies.publish(appSessionId, { ...prediction, text });
  }

  drop(appSessionId: string): void {
    const guess = this.guesses.get(appSessionId);
    if (!guess) return;
    this.guesses.delete(appSessionId);
    guess.stop.abort();
    if (guess.shown) this.dependencies.publish(appSessionId, null);
  }

  dropAll(): void {
    for (const appSessionId of [...this.guesses.keys()]) this.drop(appSessionId);
  }

  dropUnwanted(): void {
    for (const appSessionId of [...this.guesses.keys()])
      if (!this.dependencies.wanted(appSessionId)) this.drop(appSessionId);
  }
}
