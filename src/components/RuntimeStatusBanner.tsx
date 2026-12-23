import { useEffect, useState } from 'react';

import { useHistoryHealth } from '../hooks/useHistoryHealth';
import { useRuntimeHealth } from '../hooks/useRuntimeHealth';
import { useStandingToast } from '../hooks/useStandingToast';
import {
  HISTORY_PERSISTENCE_DEGRADED_MESSAGE,
  HISTORY_UNAVAILABLE_MESSAGE,
} from '../lib/historyStatusCopy';
import { hasConnectedAgentTransport } from '../lib/runtimeHealth';
import type { StandingToast } from '../lib/toast';

// A reconnect usually takes less than this, and then nothing needs saying.
const PASSING_MS = 1500;

/**
 * Raises what is wrong with the runtime and with history as notices in the
 * toast corner, so a state coming and going never moves the window's content.
 */
export default function RuntimeStatusBanner() {
  const health = useRuntimeHealth();
  const history = useHistoryHealth();
  const [seenHealthy, setSeenHealthy] = useState(false);
  useEffect(() => {
    if (health.lifecycle === 'healthy') setSeenHealthy(true);
  }, [health.lifecycle]);
  const runtime = runtimeNotice(
    health.lifecycle,
    health.transport,
    seenHealthy,
    hasConnectedAgentTransport(),
    health.reason,
  );
  useStandingToast(runtime, runtime?.variant === 'loading' ? PASSING_MS : 0);
  useStandingToast(warning(PERSISTENCE_MESSAGES[history.persistence]));
  useStandingToast(warning(history.searchUnavailableMessage));
  return null;
}

const PERSISTENCE_MESSAGES = {
  ok: undefined,
  degraded: HISTORY_PERSISTENCE_DEGRADED_MESSAGE,
  unavailable: HISTORY_UNAVAILABLE_MESSAGE,
};

function warning(message: string | undefined): StandingToast | null {
  return message ? { message, variant: 'warning' } : null;
}

const RESTARTING: StandingToast = {
  message: 'Agent runtime is restarting. History, files, and notes stay available.',
  variant: 'loading',
};

function runtimeNotice(
  lifecycle: ReturnType<typeof useRuntimeHealth>['lifecycle'],
  transport: ReturnType<typeof useRuntimeHealth>['transport'],
  seenHealthy: boolean,
  hasConnected: boolean,
  reason?: string,
): StandingToast | null {
  switch (lifecycle) {
    case 'restarting':
      return RESTARTING;
    case 'starting':
      return seenHealthy ? RESTARTING : null;
    case 'recovery-required':
      return warning(
        reason ?? 'Agent runtime needs recovery. Restart DROIDEX if sending a message still fails.',
      );
    case 'stopped':
      return seenHealthy ? warning('Agent runtime is stopped.') : null;
    case 'healthy':
    case 'degraded':
      return transport === 'disconnected' && hasConnected
        ? { message: 'Reconnecting to the agent runtime…', variant: 'loading' }
        : null;
  }
}
