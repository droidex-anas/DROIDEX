import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import {
  auth,
  refreshAuthorization,
  type OAuthClientProvider,
} from '@modelcontextprotocol/sdk/client/auth.js';
import {
  InvalidClientError,
  InvalidGrantError,
  OAuthError,
  ServerError,
  UnauthorizedClientError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';

import { ConnectorFault } from './connectorFault.js';
import type { ConnectorChallenge, ConnectorSignIn, StoredConnector } from './connectorsFile.js';

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

/** The user has to sign in again; nothing DROIDEX holds is accepted any more. */
export class SignInNeeded extends ConnectorFault {
  constructor(
    label: string,
    readonly challenge: ConnectorChallenge = {},
  ) {
    super(
      `${label} needs the user to sign in. They can do it in Settings, MCP servers, Connectors.`,
    );
  }
}

export function isLoopback({ hostname }: URL): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * Tokens go over HTTPS alone, also where the service's own metadata names another address,
 * and only where they were sent: a redirect is handed back, never followed. The MCP SDK
 * follows one within the same origin, through here again.
 */
export const secureFetch = (input: string | URL, init?: RequestInit): Promise<Response> => {
  const url = new URL(input);
  if (!isCallable(url))
    return Promise.reject(
      new ConnectorFault('It has an address without HTTPS, which DROIDEX does not use.'),
    );
  return fetch(url, { ...init, redirect: 'manual' });
};

/** Whether what is sent there stays private: it has HTTPS, or never leaves this Mac. */
export const isCallable = (url: URL) => url.protocol === 'https:' || isLoopback(url);

const signInFetch = (input: string | URL, init?: RequestInit) =>
  secureFetch(input, {
    ...init,
    signal: AbortSignal.any([
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...(init?.signal ? [init.signal] : []),
    ]),
  });

const withExpiry = (tokens: OAuthTokens): Pick<ConnectorSignIn, 'tokens' | 'expiresAt'> => ({
  tokens,
  expiresAt: tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000,
});

/**
 * Signs in to a service in the user's browser: OAuth 2.1 with PKCE, and the answer
 * taken on a loopback address. Nothing is kept until it succeeds, so a sign-in that
 * is given up leaves an earlier one as it was.
 */
export async function signInWithBrowser(
  connector: Pick<StoredConnector, 'label' | 'url' | 'ownClient' | 'scope'>,
  challenge: ConnectorChallenge,
  openUrl: (url: string) => void,
  signal: AbortSignal,
): Promise<ConnectorSignIn> {
  const { label, url: serverUrl, ownClient } = connector;
  const deadline = AbortSignal.timeout(SIGN_IN_TIMEOUT_MS);
  const ended = AbortSignal.any([signal, deadline]);
  const state = randomBytes(24).toString('base64url');
  const listener = await listenForAnswer(label, state, ended);
  // The answer comes back to a new port each time, which a registered client is held to.
  const signIn: ConnectorSignIn = ownClient
    ? { client: { client_id: ownClient.id, client_secret: ownClient.secret } }
    : {};
  let verifier = '';
  const provider: OAuthClientProvider = {
    redirectUrl: listener.redirectUrl,
    clientMetadata: {
      client_name: 'DROIDEX',
      redirect_uris: [listener.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    state: () => state,
    clientInformation: () => signIn.client,
    saveClientInformation: (client) => {
      signIn.client = client;
    },
    tokens: () => undefined,
    saveTokens: (tokens) => {
      Object.assign(signIn, withExpiry(tokens));
    },
    redirectToAuthorization: (authorizationUrl) => {
      if (authorizationUrl.hostname === 'accounts.google.com') {
        // Google leaves out the refresh token unless it is asked this way.
        authorizationUrl.searchParams.set('access_type', 'offline');
        authorizationUrl.searchParams.set('prompt', 'consent');
      }
      openUrl(authorizationUrl.href);
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
    discoveryState: () => signIn.discovery,
    saveDiscoveryState: (discovery) => {
      signIn.discovery = discovery;
    },
  };
  const options = {
    serverUrl,
    scope: connector.scope ?? challenge.scope,
    fetchFn: signInFetch,
  };
  try {
    const { resourceMetadataUrl } = challenge;
    await auth(provider, {
      ...options,
      ...(resourceMetadataUrl ? { resourceMetadataUrl: new URL(resourceMetadataUrl) } : {}),
    });
    const { code, issuer } = await listener.answer;
    const expected = signIn.discovery?.authorizationServerMetadata?.issuer;
    if (issuer !== undefined && expected !== undefined && issuer !== expected)
      throw new ConnectorFault('The sign-in answer came from another service.');
    await auth(provider, { ...options, authorizationCode: code });
    if (!signIn.tokens) throw new ConnectorFault('It gave no access.');
    signal.throwIfAborted();
    return signIn;
  } catch (error) {
    if (signal.aborted) throw new ConnectorFault('The sign-in was cancelled.', { cause: error });
    if (deadline.aborted)
      throw new ConnectorFault(`The ${label} sign-in was not finished in five minutes.`, {
        cause: error,
      });
    const problem =
      !signIn.client && isForbidden(error)
        ? refusedApp(serverUrl)
        : signInProblem(error, Boolean(ownClient));
    throw new ConnectorFault(`Could not sign in to ${label}. ${problem}`, { cause: error });
  } finally {
    listener.close();
  }
}

/** Trades the refresh token for new access. Throws SignInNeeded once the service refuses it. */
export async function refreshSignIn(
  label: string,
  signIn: ConnectorSignIn,
  /** Ends with the connection, whose access must not be used after it. */
  life: AbortSignal,
): Promise<ConnectorSignIn> {
  const { client, tokens, discovery } = signIn;
  if (!client || !tokens?.refresh_token || !discovery) throw new SignInNeeded(label);
  life.throwIfAborted();
  try {
    const next = await refreshAuthorization(discovery.authorizationServerUrl, {
      metadata: discovery.authorizationServerMetadata,
      clientInformation: client,
      refreshToken: tokens.refresh_token,
      resource: discovery.resourceMetadata?.resource,
      fetchFn: (input, init) => signInFetch(input, { ...init, signal: life }),
    });
    return { ...signIn, ...withExpiry(next) };
  } catch (error) {
    life.throwIfAborted();
    const isRefused =
      error instanceof InvalidGrantError ||
      error instanceof InvalidClientError ||
      error instanceof UnauthorizedClientError;
    if (isRefused) throw new SignInNeeded(label);
    throw new ConnectorFault(`${label} could not renew its sign-in just now. Try again shortly.`, {
      cause: error,
    });
  }
}

/** The SDK keeps the status of an answer that is not an OAuth error only in its message. */
const isForbidden = (error: unknown): boolean =>
  error instanceof ServerError && /^HTTP 40[13]:/.test(error.message);

/** Said when a service turns DROIDEX away before the browser opens. */
const refusedApp = (serverUrl: string): string =>
  new URL(serverUrl).hostname === 'mcp.figma.com'
    ? 'It only takes apps Figma has approved. With a paid Dev or Full seat, turn on the MCP server in the Figma desktop app (Dev Mode) and connect http://127.0.0.1:3845/mcp instead.'
    : 'It did not accept DROIDEX as an app.';

function signInProblem(error: unknown, hasOwnClient: boolean): string {
  if (error instanceof ConnectorFault) return error.message;
  if (error instanceof InvalidClientError || error instanceof UnauthorizedClientError)
    return hasOwnClient
      ? 'It did not accept the client ID or secret.'
      : 'It did not accept DROIDEX as an app.';
  if (error instanceof Error && /does not support dynamic client registration/i.test(error.message))
    return 'It needs a client ID, which you make in its own settings.';
  if (error instanceof OAuthError) return 'Its sign-in service answered with an error.';
  if (isUnreachable(error)) return 'Its sign-in service did not answer.';
  return 'Its sign-in service gave an answer DROIDEX could not read.';
}

/** What fetch throws, and what its time limit does. */
export const isUnreachable = (error: unknown): boolean =>
  error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError');

/** Takes the one answer the browser brings back, and refuses any other. */
async function listenForAnswer(label: string, state: string, signal: AbortSignal) {
  let accept: (answer: { code: string; issuer?: string }) => void = () => undefined;
  let refuse: (reason: unknown) => void = () => undefined;
  const answer = new Promise<{ code: string; issuer?: string }>((resolve, reject) => {
    accept = resolve;
    refuse = reject;
  });
  // The sign-in can fail before anything waits for the answer.
  answer.catch(() => undefined);
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method !== 'GET' || url.pathname !== '/callback') {
      response.writeHead(404).end();
      return;
    }
    const query = url.searchParams;
    if (query.get('state') !== state) {
      page(response, 400, 'This sign-in is no longer waiting. Start it again in DROIDEX.');
      return;
    }
    const code = query.get('code');
    if (code) {
      page(response, 200, `${label} is connected. You can close this tab and go back to DROIDEX.`);
      accept({ code, issuer: query.get('iss') ?? undefined });
      return;
    }
    page(response, 200, `${label} was not connected. You can close this tab.`);
    const isDenied = query.get('error') === 'access_denied';
    refuse(
      new ConnectorFault(isDenied ? 'Access was not allowed.' : 'It sent back no sign-in code.'),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new ConnectorFault('No loopback address is free.');
  const stop = () => {
    refuse(signal.reason);
  };
  signal.addEventListener('abort', stop, { once: true });
  return {
    redirectUrl: `http://127.0.0.1:${String(address.port)}/callback`,
    answer,
    close: () => {
      signal.removeEventListener('abort', stop);
      server.close();
      server.closeIdleConnections();
    },
  };
}

function page(response: ServerResponse, status: number, text: string): void {
  const safe = text.replace(/[&<>"]/g, (character) => `&#${String(character.charCodeAt(0))};`);
  response
    .writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'Referrer-Policy': 'no-referrer',
      Connection: 'close',
    })
    .end(
      `<!doctype html><meta name="color-scheme" content="light dark"><title>DROIDEX</title>` +
        `<body style="font:15px/1.5 system-ui;margin:20vh auto;max-width:28rem;padding:0 1.5rem"><p>${safe}</p>`,
    );
}
