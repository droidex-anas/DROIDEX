import { useEffect, useRef, useState } from 'react';
import { PROVIDER_LABELS } from '../features/providers/providerIdentity';
import { bridge } from '../lib/bridge';
import { checkHarnessClis, refreshProviders, updateHarnessCli } from '../lib/commands';
import { toast } from '../lib/toast';
import { HARNESS_CLI_PROVIDER_KINDS, type HarnessCliState } from '@droidex/protocol';

const HARNESS_CLI_PROVIDERS = HARNESS_CLI_PROVIDER_KINDS;

// The detected harness binaries, re-checked on mount. Readiness refresh is opt-in:
// onboarding starts its own probe round when the wizard enters the agents step.
export function useHarnessClis({ refreshReadiness = false } = {}): HarnessCliState[] | null {
  const [clis, setClis] = useState<HarnessCliState[] | null>(null);

  useEffect(() => {
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'harness.cli.report') setClis(event.clis);
    });
    checkHarnessClis();
    if (refreshReadiness) refreshProviders();
    return unsubscribe;
  }, [refreshReadiness]);

  return clis;
}

// Updates harness CLIs once per launch when enabled, and announces
// the outcome of any update that changed something, wherever it was started.
export function useHarnessCliAutoUpdate(enabled: boolean): void {
  const launchHandled = useRef(false);

  useEffect(() => {
    if (!enabled || launchHandled.current) return;
    launchHandled.current = true;
    for (const provider of HARNESS_CLI_PROVIDERS) updateHarnessCli(provider);
  }, [enabled]);

  useEffect(
    () =>
      bridge.subscribe((event) => {
        if (event.type !== 'harness.cli.update.done') return;
        const label = PROVIDER_LABELS[event.provider];
        if (!event.ok) {
          toast.error(`Couldn't update ${label}. See Settings → Setup & updates.`);
          return;
        }
        if (event.version && event.version !== event.previousVersion) {
          toast.success(`${label} updated to ${event.version}.`);
        }
      }),
    [],
  );
}
