// Single-producer, single-consumer async queue for provider prompts and turn events.
export class MessageQueue<T> implements AsyncIterable<T> {
  private readonly queued: T[] = [];
  private waiting?: { resolve: (value: IteratorResult<T>) => void; reject: (error: Error) => void };
  private ended = false;
  private failure?: Error;

  get isEnded(): boolean {
    return this.ended;
  }

  push(message: T): void {
    if (this.ended) return;
    const waiting = this.waiting;
    if (waiting) {
      this.waiting = undefined;
      waiting.resolve({ value: message, done: false });
    } else this.queued.push(message);
  }

  /** What was queued and never read, taken out of the queue. */
  drain(): T[] {
    return this.queued.splice(0);
  }

  close(error?: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.failure = error;
    const waiting = this.waiting;
    this.waiting = undefined;
    if (error) waiting?.reject(error);
    else waiting?.resolve({ value: undefined, done: true });
  }

  async next(): Promise<IteratorResult<T>> {
    if (this.queued.length > 0) return { value: this.queued.shift() as T, done: false };
    if (this.failure) throw this.failure;
    if (this.ended) return { value: undefined, done: true };
    return await new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
    });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this;
  }
}
