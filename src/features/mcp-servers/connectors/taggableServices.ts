import type { McpServerInfo, SkillInfo } from '@droidex/protocol';

import { connectorTag } from '../../../lib/appTools';
import { bridge } from '../../../lib/bridge';
import { openExternal } from '../../../lib/onboarding';
import { dismissToast, pushToast, toast } from '../../../lib/toast';
import { cancelConnectorSignIn, listTaggableServers, prepareServer, type TagChat } from '../client';

let sequence = 0;
const nextRequestId = () => `service-${Date.now().toString(36)}-${String(++sequence)}`;

export interface TaggableService {
  server: McpServerInfo;
  tag: SkillInfo;
  /** Whether the chat can use it as it is, so that a tag for it means something. */
  isReady: boolean;
}

function aboutService({ owner, status, requiresAuth, error }: McpServerInfo): string {
  if (status === 'failed') return error ?? 'It did not start in this chat';
  if (requiresAuth)
    return status === 'disconnected'
      ? 'Sign in to use it'
      : 'Works if you signed in to it in Droid';
  if (owner === 'shared') return 'Use this server you added';
  return status === 'unchecked'
    ? 'Works if you connected it before this chat began'
    : 'Use this connected service';
}

const asService = (server: McpServerInfo): TaggableService => ({
  server,
  tag: connectorTag(server, aboutService(server)),
  isReady: server.status === 'connected' || server.status === 'unchecked',
});

/** Whether a server's name can stand in a prompt and be read back out of it. */
const isTaggable = ({ name }: Pick<McpServerInfo, 'name'>) => /^[\w.-]+$/.test(name);

/** Asks for the services a chat can tag, and returns how to stop waiting for the answer. */
export function listServices(
  chat: TagChat,
  onListed: (services: TaggableService[]) => void,
): () => void {
  const requestId = nextRequestId();
  const unsubscribe = bridge.subscribe((event) => {
    if (event.type !== 'mcp.catalog' && event.type !== 'mcp.error') return;
    if (event.requestId !== requestId) return;
    onListed(event.type === 'mcp.catalog' ? event.servers.filter(isTaggable).map(asService) : []);
  });
  listTaggableServers(requestId, chat);
  return unsubscribe;
}

/**
 * Has a chat able to use a service that it cannot use yet, waiting for the user to sign in
 * in their browser where that is needed. Resolves with the service as the chat has it now,
 * or with nothing when only a new chat can have it or the user gave up. Rejects with why it
 * cannot be used.
 */
function prepareService(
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
        const cancelSignIn = () => {
          if (serverName) cancelConnectorSignIn(nextRequestId(), serverName);
        };
        waiting = pushToast(`Finish signing in to ${label} in your browser.`, 'loading', 0, {
          label: 'Cancel',
          run: () => {
            isCancelled = true;
            cancelSignIn();
          },
        });
        openExternal(event.authUrl).catch(() => {
          cancelSignIn();
          settle(() => {
            reject(new Error('Your browser could not be opened to sign in. Try again.'));
          });
        });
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
    const unsubscribeReplaced = bridge.subscribeRuntimeReplaced((_, resentRequestIds) => {
      if (resentRequestIds.has(requestId)) return;
      settle(() => {
        reject(new Error('DROIDEX restarted before this finished. Try again.'));
      });
    });
    if (!prepareServer(requestId, server, chat))
      settle(() => {
        reject(new Error('DROIDEX is not connected right now. Try again shortly.'));
      });
  });
}

/**
 * Prepares a service picked in the composer and stages its tag, or says why there is none.
 * `stage` answers whether the chat it was picked in is still the one on screen.
 */
export async function prepareTag(
  { server, tag: { name: label } }: TaggableService,
  chat: TagChat,
  stage: (tag: SkillInfo) => boolean,
): Promise<void> {
  try {
    const done = await prepareService(server, label, chat);
    if (done.isCancelled) return;
    const service = done.server && asService(done.server);
    if (!service)
      toast.info(
        `${label} is connected. This chat keeps the tools it began with, so start a new one to use it.`,
      );
    else if (!service.isReady) toast.error(`${label} cannot be used in this chat yet.`);
    else if (!stage(service.tag)) toast.success(`${label} is connected.`);
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
  }
}
