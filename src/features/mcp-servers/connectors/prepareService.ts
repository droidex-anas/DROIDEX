import type { McpServerInfo, ProviderKind } from '@droidex/protocol';

import { bridge } from '../../../lib/bridge';
import { openExternal } from '../../../lib/onboarding';
import { dismissToast, pushToast } from '../../../lib/toast';
import { cancelConnectorSignIn, prepareServer } from '../client';

let sequence = 0;
const nextRequestId = () => `prepare-${Date.now().toString(36)}-${String(++sequence)}`;

export interface TagChat {
  provider: ProviderKind;
  appSessionId: string | null;
  cwd: string | undefined;
}

/**
 * Has a chat able to use a service that it cannot use yet, waiting for the user to sign in
 * in their browser where that is needed. Resolves with the service as the chat has it now,
 * or with nothing when only a new chat can have it or the user gave up. Rejects with why it
 * cannot be used.
 */
export function prepareService(
  server: McpServerInfo,
  label: string,
  chat: TagChat,
): Promise<{ server?: McpServerInfo; isCancelled?: boolean }> {
  const requestId = nextRequestId();
  return new Promise((resolve, reject) => {
    let waiting: number | undefined;
    let isCancelled = false;
    const settle = (finish: () => void) => {
      unsubscribe();
      unsubscribeReplaced();
      if (waiting !== undefined) dismissToast(waiting);
      finish();
    };
    const unsubscribe = bridge.subscribe((event) => {
      if (!('requestId' in event) || event.requestId !== requestId) return;
      if (event.type === 'mcp.authRequested' && event.authUrl) {
        const { serverName } = event;
        waiting = pushToast(`Finish signing in to ${label} in your browser.`, 'loading', 0, {
          label: 'Cancel',
          run: () => {
            isCancelled = true;
            if (serverName) cancelConnectorSignIn(nextRequestId(), serverName);
          },
        });
        void openExternal(event.authUrl);
      }
      if (event.type === 'mcp.catalog')
        settle(() => {
          resolve(isCancelled ? { isCancelled } : { server: event.servers.at(0) });
        });
      if (event.type === 'mcp.error')
        settle(() => {
          if (isCancelled) resolve({ isCancelled });
          else reject(new Error(event.message));
        });
    });
    const unsubscribeReplaced = bridge.subscribeRuntimeReplaced(() => {
      settle(() => {
        reject(new Error('DROIDEX restarted before this finished. Try again.'));
      });
    });
    prepareServer(requestId, server, chat);
  });
}
