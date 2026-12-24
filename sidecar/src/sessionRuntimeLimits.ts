import { CHILD_RUNTIME_IDLE_RETIREMENT_MS } from './childRuntimeRetirement.js';
import { SESSION_RUNTIME_IDLE_RETIREMENT_MS } from './sessionRuntimeRetirement.js';
import { boundedInt } from './values.js';

interface RuntimeLimits {
  maxLiveRuntimes: number;
  maxQueuedRuntimes: number;
  childRuntimeIdleMs: number;
  sessionRuntimeIdleMs: number;
}

const MAX_OPEN_CHILD_SESSIONS = boundedInt(
  process.env.DROID_CONTROL_MAX_OPEN_CHILD_SESSIONS,
  4,
  1,
  24,
);
const MAX_LIVE_CHILD_RUNTIMES = boundedInt(
  process.env.DROID_CONTROL_MAX_LIVE_CHILD_RUNTIMES,
  MAX_OPEN_CHILD_SESSIONS,
  1,
  MAX_OPEN_CHILD_SESSIONS,
);
const MAX_QUEUED_CHILD_RUNTIMES = boundedInt(
  process.env.DROID_CONTROL_MAX_QUEUED_CHILD_RUNTIMES,
  16,
  0,
  64,
);

// Production runtime limits. The overrides exist so tests can drive admission,
// queueing, and retirement without waiting on a clock.
export function runtimeLimits(dependencies: Partial<RuntimeLimits> | undefined) {
  return {
    maxOpenSessions: MAX_OPEN_CHILD_SESSIONS,
    maxLiveRuntimes: dependencies?.maxLiveRuntimes ?? MAX_LIVE_CHILD_RUNTIMES,
    maxQueuedRuntimes: dependencies?.maxQueuedRuntimes ?? MAX_QUEUED_CHILD_RUNTIMES,
    childRuntimeIdleMs: dependencies?.childRuntimeIdleMs ?? CHILD_RUNTIME_IDLE_RETIREMENT_MS,
    sessionRuntimeIdleMs: dependencies?.sessionRuntimeIdleMs ?? SESSION_RUNTIME_IDLE_RETIREMENT_MS,
  };
}
