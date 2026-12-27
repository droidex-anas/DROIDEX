import { useEffect } from 'react';
import { useStoreDispatch } from '../../hooks/useStore';
import { pushToast } from '../../lib/toast';

// A server that is down is down in every chat, so each is said once while the app runs.
const told = new Set<string>();

// MCP servers the harness could not start: said in a toast that
// links to their settings, keeping the composer's row for its own controls.
export function useMcpServersOffToast(names: readonly string[] | undefined): void {
  const dispatch = useStoreDispatch();
  const failed = names?.join('\n') ?? '';
  useEffect(() => {
    if (!failed) return;
    const news = failed.split('\n').filter((name) => !told.has(name));
    if (news.length === 0) return;
    for (const name of news) told.add(name);
    pushToast(`Didn’t start: ${news.join(', ')}`, 'error', 8000, {
      label: 'MCP settings',
      run: () => {
        dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'MCP servers' } });
      },
    });
  }, [dispatch, failed]);
}
