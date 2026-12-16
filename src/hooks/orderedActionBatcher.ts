export interface OrderedActionBatcher<Action> {
  pushBridge(action: Action): void;
  pushBridgeBatch(actions: readonly Action[]): void;
  flushBridge(): void;
  dispatchLocal(action: Action): void;
  dispose(): void;
}

export function createOrderedActionBatcher<Action, Timer>({
  dispatchOne,
  dispatchBatch,
  schedule,
  cancel,
  delayMs,
  burstDelayMs,
  burstThreshold,
}: {
  dispatchOne: (action: Action) => void;
  dispatchBatch: (actions: Action[]) => void;
  schedule: (callback: () => void, delayMs: number) => Timer;
  cancel: (timer: Timer) => void;
  delayMs: number;
  /** Optional longer cooldown used only while consecutive flushes carry at
      least `burstThreshold` queued actions (sustained high-rate streams). */
  burstDelayMs?: number;
  burstThreshold?: number;
}): OrderedActionBatcher<Action> {
  let queued: Action[] = [];
  let timer: Timer | null = null;
  let disposed = false;

  const flushQueue = (keepCooldown: boolean) => {
    if (timer !== null) cancel(timer);
    timer = null;
    if (queued.length === 0) return;
    const actions = queued;
    queued = [];
    dispatchBatch(actions);
    // Keep the cooldown window open after a timer-driven flush so sustained
    // bursts cannot bypass the batch interval via leading-edge dispatch 1-4ms
    // later; once quiet, the next wakeup sees an empty queue and restores
    // immediate 0ms leading-edge latency.
    if (keepCooldown && !disposed) {
      const nextDelay =
        burstDelayMs !== undefined &&
        burstThreshold !== undefined &&
        actions.length >= burstThreshold
          ? burstDelayMs
          : delayMs;
      timer = schedule(onTimer, nextDelay);
    }
  };

  const onTimer = () => {
    flushQueue(true);
  };

  const flushFollowers = () => {
    flushQueue(false);
  };

  const pushBridgeBatch = (actions: readonly Action[]) => {
    if (disposed || actions.length === 0) return;
    if (timer === null) {
      if (actions.length === 1) dispatchOne(actions[0]);
      else dispatchBatch([...actions]);
      timer = schedule(onTimer, delayMs);
      return;
    }
    queued.push(...actions);
  };

  return {
    pushBridge(action) {
      pushBridgeBatch([action]);
    },
    pushBridgeBatch,
    flushBridge: flushFollowers,
    dispatchLocal(action) {
      flushFollowers();
      dispatchOne(action);
    },
    dispose() {
      if (disposed) return;
      flushFollowers();
      disposed = true;
    },
  };
}
