import { useEffect } from 'react';
import { useStoreDispatch } from '../../hooks/useStore';
import { pushToast } from '../../lib/toast';

// Chats already told, so switching back to one does not raise it again.
const told = new Set<string>();

// MCP servers the harness could not start: said once per chat in a toast that
// links to their settings, keeping the composer's row for its own controls.
export function useMcpServersOffToast(
  appSessionId: string | null | undefined,
  names: readonly string[] | undefined,
): void {
  const dispatch = useStoreDispatch();
  const list = names?.join(', ') ?? '';
  useEffect(() => {
    if (!appSessionId || !list) return;
    const key = `${appSessionId}:${list}`;
    if (told.has(key)) return;
    told.add(key);
    pushToast(`Didn’t start: ${list}`, 'error', 8000, {
      label: 'MCP settings',
      run: () => {
        dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'MCP servers' } });
      },
    });
  }, [appSessionId, dispatch, list]);
}
