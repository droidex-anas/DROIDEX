import { useCallback, useRef, useState } from 'react';
import type { SecretResult } from '../../lib/desktopContract';

/**
 * Runs one vault action at a time and keeps the reason it was refused. `busy`
 * names the action in flight for its button's spinner; the ref is the real
 * guard, since a second press in the same tick would slip past state alone.
 * Resolves true once the vault has applied the action.
 */
export function useVaultAction<Action extends string = 'save'>() {
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  const run = useCallback(
    async (
      action: Action,
      call: () => Promise<SecretResult | undefined> | undefined,
    ): Promise<boolean> => {
      if (running.current) return false;
      running.current = true;
      setBusy(action);
      setError(null);
      try {
        const result = await call();
        if (result && !result.ok) setError(result.error);
        return result?.ok === true;
      } catch (error) {
        console.error('A vault action failed:', error);
        setError('DROIDEX could not reach the vault. Try again.');
        return false;
      } finally {
        running.current = false;
        setBusy(null);
      }
    },
    [],
  );

  return { busy, error, setError, run };
}
