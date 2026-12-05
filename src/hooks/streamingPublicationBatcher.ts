import type { OrderedActionBatcher } from './orderedActionBatcher';

export interface StreamingPublicationBatcher<Action> {
  pushBridgeBatch(actions: readonly Action[]): void;
  dispatchLocal(action: Action): void;
  dispose(): void;
}

// Holds pure off-screen stream deltas on a coarse lane without changing their
// order. The first non-deferrable bridge or local action behind them is a
// ordering barrier, so every held delta commits before that barrier can reduce.
export function createStreamingPublicationBatcher<Action, Timer>({
  fastLane,
  isDeferrable,
  dispatchOne,
  dispatchBatch,
  schedule,
  cancel,
  delayMs,
}: {
  fastLane: OrderedActionBatcher<Action>;
  isDeferrable: (action: Action) => boolean;
  dispatchOne: (action: Action) => void;
  dispatchBatch: (actions: Action[]) => void;
  schedule: (callback: () => void, delayMs: number) => Timer;
  cancel: (timer: Timer) => void;
  delayMs: number;
}): StreamingPublicationBatcher<Action> {
  let deferred: Action[] = [];
  let timer: Timer | null = null;
  let disposed = false;

  const flushDeferred = () => {
    if (deferred.length === 0) return;
    fastLane.flushBridge();
    if (timer !== null) cancel(timer);
    timer = null;
    const actions = deferred;
    deferred = [];
    dispatchBatch(actions);
  };

  const defer = (actions: readonly Action[]) => {
    if (actions.length === 0) return;
    deferred.push(...actions);
    timer ??= schedule(flushDeferred, delayMs);
  };

  const pushBridgeBatch = (actions: readonly Action[]) => {
    if (disposed || actions.length === 0) return;
    let index = 0;
    while (index < actions.length) {
      const deferrable = isDeferrable(actions[index]);
      let end = index + 1;
      while (end < actions.length && isDeferrable(actions[end]) === deferrable) end += 1;
      const segment = actions.slice(index, end);
      if (deferrable) defer(segment);
      else {
        flushDeferred();
        fastLane.pushBridgeBatch(segment);
      }
      index = end;
    }
  };

  return {
    pushBridgeBatch,
    dispatchLocal(action) {
      fastLane.flushBridge();
      flushDeferred();
      dispatchOne(action);
    },
    dispose() {
      if (disposed) return;
      fastLane.dispose();
      flushDeferred();
      disposed = true;
    },
  };
}
