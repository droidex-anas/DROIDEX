import { useEffect, useRef, useState } from 'react';
import type { ConnectorInput } from '@droidex/protocol';

import { bridge } from '../../../lib/bridge';
import {
  cancelConnectorSignIn,
  connectService,
  disconnectService,
  signInToAddedServer,
  signInToConnector,
} from '../client';
import { openExternal } from '../../../lib/onboarding';

interface Pending {
  key: string;
  /** Known once the service asks for a sign-in, or from the start for one with a fixed name. */
  serverName?: string;
  /** Given up, maybe before the service had even asked for a sign-in. */
  isCancelled?: boolean;
  settle: (problem?: string) => void;
}

/** An added server's own name may also be a connector's. */
export const addedKey = (serverName: string) => `added ${serverName}`;

let sequence = 0;
const nextRequestId = () => `connector-${Date.now().toString(36)}-${String(++sequence)}`;

const sendCancel = (serverName: string | undefined) => {
  if (serverName) cancelConnectorSignIn(nextRequestId(), serverName);
};

/**
 * The connections being made. A sign-in waits for the user in their browser, so each
 * one runs beside the page's own requests and says for itself how it ended.
 */
export function useConnectorRequests() {
  const pending = useRef(new Map<string, Pending>());
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const requests = pending.current;
    const unsubscribe = bridge.subscribe((event) => {
      if (!('requestId' in event) || event.requestId == null) return;
      const request = requests.get(event.requestId);
      if (!request) return;
      if (event.type === 'mcp.authRequested' && event.authUrl) {
        request.serverName = event.serverName;
        if (request.isCancelled) sendCancel(event.serverName);
        else
          openExternal(event.authUrl).catch(() => {
            sendCancel(event.serverName);
            request.settle('Your browser could not be opened to sign in. Try again.');
          });
      }
      if (event.type === 'mcp.error') request.settle(event.message);
      if (event.type === 'mcp.catalog') request.settle();
    });
    const unsubscribeReplaced = bridge.subscribeRuntimeReplaced((_, resentRequestIds) => {
      for (const [requestId, request] of requests)
        if (!resentRequestIds.has(requestId))
          request.settle('DROIDEX restarted before this finished. Try again.');
    });
    return () => {
      unsubscribe();
      unsubscribeReplaced();
    };
  }, []);

  /** Resolves with whether it was done or given up, and rejects with why it failed. */
  const run = (key: string, send: (requestId: string) => void, serverName?: string) =>
    new Promise<boolean>((resolve, reject) => {
      const requestId = nextRequestId();
      const settle = (problem?: string) => {
        const isCancelled = pending.current.get(requestId)?.isCancelled;
        pending.current.delete(requestId);
        setWaiting(new Set([...pending.current.values()].map((request) => request.key)));
        if (problem === undefined) resolve(true);
        else if (isCancelled) resolve(false);
        else reject(new Error(problem));
      };
      pending.current.set(requestId, { key, serverName, settle });
      setWaiting((keys) => new Set(keys).add(key));
      send(requestId);
    });

  return {
    isWaiting: (key: string) => waiting.has(key),
    connect: (key: string, input: ConnectorInput) =>
      run(
        key,
        (requestId) => {
          connectService(requestId, input);
        },
        'preset' in input ? key : undefined,
      ),
    signIn: (serverName: string) =>
      run(
        serverName,
        (requestId) => {
          signInToConnector(requestId, serverName);
        },
        serverName,
      ),
    /** Connects DROIDEX to a server of Droid's settings. */
    signInToAdded: (serverName: string, cwd?: string) =>
      run(addedKey(serverName), (requestId) => {
        signInToAddedServer(requestId, serverName, cwd);
      }),
    disconnect: (serverName: string) =>
      run(`disconnect ${serverName}`, (requestId) => {
        disconnectService(requestId, serverName);
      }),
    /** Stops waiting for a sign-in, also one that was started before this page opened. */
    cancel: (key: string) => {
      const request = [...pending.current.values()].find((candidate) => candidate.key === key);
      if (request) request.isCancelled = true;
      sendCancel(request ? request.serverName : key);
    },
  };
}

export type ConnectorRequests = ReturnType<typeof useConnectorRequests>;
