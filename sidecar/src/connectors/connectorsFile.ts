import type { ConnectorPreset } from '@droidex/protocol';
import type { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { z } from 'zod';

import { ConnectorFault } from './connectorFault.js';

/** One tool of a service, as chats are given it. */
export interface ConnectorTool {
  /** The name a harness can call it by, which the service may spell differently. */
  name: string;
  remoteName: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnly?: boolean;
  destructive?: boolean;
}

/** What the browser sign-in left behind. */
export interface ConnectorSignIn {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  /** When the access token ends, in epoch milliseconds. */
  expiresAt?: number;
  discovery?: OAuthDiscoveryState;
}

/** How a service said it is signed in to. */
export interface ConnectorChallenge {
  resourceMetadataUrl?: string;
  scope?: string;
}

export interface StoredConnector {
  /**
   * This connection alone. Signing in again or connecting anew makes another, so what a
   * chat was given or allowed for one account never reaches the next.
   */
  id: string;
  /** Its MCP server in every chat, such as `droidex-notion`. */
  name: string;
  label: string;
  preset?: ConnectorPreset;
  url: string;
  /** Set for a service that speaks MCP's older transport. */
  transport?: 'sse';
  headers?: Record<string, string>;
  /** The OAuth app the user registered, kept when a sign-in ends. */
  ownClient?: { id: string; secret?: string };
  /** What the service asked to be granted. */
  scope?: string;
  /** Absent for a service that needs no sign-in in the browser. */
  signIn?: ConnectorSignIn;
  isSignedOut?: boolean;
  /** Kept once it has asked for a sign-in, as some list their tools to anyone. */
  challenge?: ConnectorChallenge;
  tools: ConnectorTool[];
}

/** Where the connectors are kept. It holds their tokens, so it is only ever encrypted. */
export interface ConnectorsFile {
  read(): Promise<StoredConnector[]>;
  write(connectors: readonly StoredConnector[]): Promise<void>;
}

const REQUEST = 'connectors.request';
const RESULT = 'connectors.result';
const ANSWER_TIMEOUT_MS = 10_000;

const resultSchema = z.object({
  type: z.literal(RESULT),
  id: z.number(),
  value: z.object({ connectors: z.array(z.unknown()) }).optional(),
  error: z.string().optional(),
});

let requests = 0;

/** Asks the desktop app, which alone can reach the system keychain. */
function ask(op: 'read' | 'write', value?: { connectors: readonly StoredConnector[] }) {
  return new Promise<StoredConnector[]>((resolve, reject) => {
    const send = process.send?.bind(process);
    if (!send) {
      reject(new ConnectorFault('Connected services need the DROIDEX desktop app.'));
      return;
    }
    const id = ++requests;
    const settle = (finish: () => void) => {
      clearTimeout(timeout);
      process.off('message', onMessage);
      finish();
    };
    const onMessage = (message: unknown) => {
      const { data } = resultSchema.safeParse(message);
      if (data?.id !== id) return;
      settle(() => {
        if (data.error) reject(new ConnectorFault(data.error));
        // DROIDEX wrote the document itself, and only its own keychain entry can.
        else resolve((data.value?.connectors ?? []) as StoredConnector[]);
      });
    };
    const timeout = setTimeout(() => {
      settle(() => {
        reject(new ConnectorFault('DROIDEX could not open your connected services.'));
      });
    }, ANSWER_TIMEOUT_MS);
    process.on('message', onMessage);
    send({ type: REQUEST, id, op, ...(value ? { value } : {}) });
  });
}

export const desktopConnectorsFile: ConnectorsFile = {
  // Without the app there is nowhere they could have been kept.
  read: () => (process.send ? ask('read') : Promise.resolve([])),
  write: async (connectors) => {
    await ask('write', { connectors });
  },
};
