import { useEffect } from 'react';
import { bridge } from '../lib/bridge';
import { listSessions } from '../lib/commands';
import type { WorkspaceScope } from '../lib/workspaces';

// Single owner of the sidebar's `sessions.list` request.
export function useWorkspaceSessionList(scopes: readonly WorkspaceScope[], enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const workspaceCwds = [...new Set(scopes.flatMap((scope) => scope.executionCwds))];
    const refresh = () => {
      listSessions({ workspaceCwds, includePlainChats: true });
    };
    refresh();
    return bridge.onReconnected(refresh);
  }, [enabled, scopes]);
}
