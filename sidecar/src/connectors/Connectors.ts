import {
  CONNECTOR_PRESETS,
  connectorServerName,
  type ConnectorInput,
  type ConnectorPreset,
} from '@droidex/protocol';

import { errMsg } from '../errors.js';
import type { ConnectorClient } from './connectorClient.js';
import {
  desktopConnectorsFile,
  type ConnectorsFile,
  type ConnectorTool,
  type StoredConnector,
} from './connectorsFile.js';

const PRESET_ADDRESSES: Record<ConnectorPreset, { url: string; scope?: string }> = {
  notion: { url: 'https://mcp.notion.com/mcp' },
  linear: { url: 'https://mcp.linear.app/mcp' },
  gmail: {
    url: 'https://gmailmcp.googleapis.com/mcp/v1',
    // Read, draft, send and label. Google lists twenty more, for settings and other apps.
    scope: ['readonly', 'compose', 'modify']
      .map((name) => `https://www.googleapis.com/auth/gmail.${name}`)
      .join(' '),
  },
};

/** Renewed this long before it ends, so no call starts with access about to run out. */
const RENEW_AHEAD_MS = 60_000;
/** A connector as it stands, with nothing in it that is secret. */
export interface ConnectorState {
  name: string;
  label: string;
  preset?: ConnectorPreset;
  url: string;
  tools: readonly ConnectorTool[];
  state: 'connected' | 'signed-out' | 'signing-in' | 'unreachable';
  problem?: string;
}

type OpenUrl = (url: string, name: string) => void;

/** All a model reads of a connector before it loads the tools: enough names to know it has them. */
export function connectorDescription({ label, tools }: ConnectorState): string {
  const names = tools.map(({ name }) => name).join(', ');
  const shown =
    names.length > 240 ? `${names.slice(0, names.lastIndexOf(',', 240))} and more` : names;
  return `${label}, which the user connected in DROIDEX. Tools: ${shown}.`;
}

/**
 * The services the user connected, and the only way to reach them. It keeps their
 * tokens, so a chat is given a connector's tools and never what they are called with.
 */
export class Connectors {
  private connectors?: Promise<StoredConnector[]>;
  private writes: Promise<void> = Promise.resolve();
  private readonly clients = new Map<string, Promise<ConnectorClient>>();
  private readonly renewals = new Map<string, Promise<void>>();
  private readonly signIns = new Map<string, { label: string; controller: AbortController }>();
  private readonly problems = new Map<string, string>();

  constructor(
    private readonly file: ConnectorsFile,
    private readonly addresses = PRESET_ADDRESSES,
  ) {}

  async list(): Promise<ConnectorState[]> {
    const stored = await this.load();
    const waiting = [...this.signIns]
      .filter(([name]) => !stored.some((connector) => connector.name === name))
      .map(
        ([name, { label }]): ConnectorState => ({
          name,
          label,
          preset: CONNECTOR_PRESETS.find(({ id }) => connectorServerName(id) === name)?.id,
          url: '',
          tools: [],
          state: 'signing-in',
        }),
      );
    return [...stored.map((connector) => this.stateOf(connector)), ...waiting];
  }

  private stateOf(connector: StoredConnector): ConnectorState {
    const { name, label, preset, url, tools, isSignedOut } = connector;
    const problem = this.problems.get(name);
    let state: ConnectorState['state'] = problem ? 'unreachable' : 'connected';
    if (isSignedOut) state = 'signed-out';
    if (this.signIns.has(name)) state = 'signing-in';
    return { name, label, preset, url, tools, state, ...(problem ? { problem } : {}) };
  }

  /** Reads the file again after it could not be read, and asks every service for its tools. */
  async check(): Promise<void> {
    const stored = await this.load();
    await Promise.all(
      stored
        .filter(({ isSignedOut }) => !isSignedOut)
        .map(({ name }) => this.readTools(name).catch(() => undefined)),
    );
  }

  /** Connects a service, waiting for the user to sign in where it needs that. */
  async add(input: ConnectorInput, openUrl: OpenUrl): Promise<string> {
    const stored = await this.load();
    const connector = this.newConnector(input, stored);
    if (stored.some(({ name }) => name === connector.name))
      throw new Error(`${connector.label} is already connected.`);
    await this.connect(connector, openUrl);
    return connector.name;
  }

  async signIn(name: string, openUrl: OpenUrl): Promise<void> {
    await this.connect(await this.require(name), openUrl);
  }

  cancelSignIn(name: string): void {
    this.signIns.get(name)?.controller.abort();
  }

  async remove(name: string): Promise<void> {
    this.cancelSignIn(name);
    await this.save((connectors) => connectors.filter((connector) => connector.name !== name));
    this.problems.delete(name);
    await this.closeClient(name);
  }

  async call(
    name: string,
    tool: ConnectorTool,
    input: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ) {
    const { label } = await this.require(name);
    try {
      const client = await this.client(name);
      const result = await client.call(tool.remoteName, input, signal);
      this.problems.delete(name);
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      throw await this.noteProblem(name, label, error);
    }
  }

  private newConnector(input: ConnectorInput, stored: readonly StoredConnector[]): StoredConnector {
    const [id, secret] = [input.client?.id.trim(), input.client?.secret?.trim()];
    const ownClient = id ? { ownClient: { id, ...(secret ? { secret } : {}) } } : {};
    if ('preset' in input) {
      const preset = CONNECTOR_PRESETS.find((known) => known.id === input.preset);
      if (!preset) throw new Error('DROIDEX does not know this service.');
      if (preset.id === 'gmail' && !(id && secret))
        throw new Error('Gmail needs the client ID and secret from your Google Cloud project.');
      return {
        name: connectorServerName(preset.id),
        label: preset.name,
        preset: preset.id,
        ...this.addresses[preset.id],
        ...ownClient,
        tools: [],
      };
    }
    const label = input.name.trim();
    if (!label) throw new Error('Give it a name.');
    const headers = Object.entries(input.headers ?? {});
    return {
      name: freeName(label, stored),
      label,
      url: serviceAddress(input.url),
      ...(headers.length > 0 ? { headers: Object.fromEntries(headers) } : {}),
      ...ownClient,
      tools: [],
    };
  }

  private async connect(connector: StoredConnector, openUrl: OpenUrl): Promise<void> {
    const { name, label } = connector;
    if (this.signIns.has(name)) throw new Error(`${label} is already waiting for you to sign in.`);
    const controller = new AbortController();
    this.signIns.set(name, { label, controller });
    try {
      const connected = await this.reach(connector, openUrl, controller.signal);
      controller.signal.throwIfAborted();
      await this.save((connectors) => [
        ...connectors.filter((existing) => existing.name !== name),
        connected,
      ]);
      this.problems.delete(name);
      await this.closeClient(name);
    } catch (error) {
      if (controller.signal.aborted)
        throw new Error('The sign-in was cancelled.', { cause: error });
      const { connectorProblem } = await import('./connectorClient.js');
      throw new Error(connectorProblem(label, error), { cause: error });
    } finally {
      this.signIns.delete(name);
    }
  }

  /** The connector with its access and tools. A service that needs no sign-in is asked no further. */
  private async reach(
    connector: StoredConnector,
    openUrl: OpenUrl,
    signal: AbortSignal,
  ): Promise<StoredConnector> {
    const [{ ConnectorClient: Client }, { signInWithBrowser, SignInNeeded }, { usableTools }] =
      await Promise.all([
        import('./connectorClient.js'),
        import('./connectorSignIn.js'),
        import('./connectorTools.js'),
      ]);
    const { label, url, headers = {}, preset, ownClient } = connector;
    const read = async (access: Record<string, string>) => {
      const client = new Client(label, url, { headers: () => Promise.resolve(access) });
      try {
        return usableTools(connector.name, await client.listTools());
      } finally {
        await client.close();
      }
    };
    let challenge: InstanceType<typeof SignInNeeded>['challenge'] = {};
    try {
      const tools = await read(headers);
      // Google lists its tools to anyone, and only a call shows that nobody signed in.
      if (!preset && !ownClient)
        return { ...connector, tools, signIn: undefined, isSignedOut: undefined };
    } catch (error) {
      if (!(error instanceof SignInNeeded)) throw error;
      if (Object.keys(headers).length > 0)
        throw new Error(`${label} did not accept the token or headers.`, { cause: error });
      challenge = error.challenge;
    }
    const signIn = await signInWithBrowser(
      connector,
      challenge,
      (address) => {
        openUrl(address, connector.name);
      },
      signal,
    );
    const tools = await read(bearer(signIn.tokens?.access_token));
    return { ...connector, signIn, tools, isSignedOut: undefined };
  }

  private async readTools(name: string): Promise<void> {
    const { label } = await this.require(name);
    try {
      const [client, { usableTools }] = await Promise.all([
        this.client(name),
        import('./connectorTools.js'),
      ]);
      const tools = usableTools(name, await client.listTools());
      this.problems.delete(name);
      await this.patch(name, { tools });
    } catch (error) {
      throw await this.noteProblem(name, label, error);
    }
  }

  private client(name: string): Promise<ConnectorClient> {
    const open = this.clients.get(name);
    if (open) return open;
    const client = (async () => {
      const { ConnectorClient: Client } = await import('./connectorClient.js');
      const { label, url, signIn } = await this.require(name);
      return new Client(label, url, {
        headers: () => this.headers(name),
        ...(signIn ? { renew: (refused) => this.renew(name, refused) } : {}),
      });
    })();
    this.clients.set(name, client);
    client.catch(() => this.clients.delete(name));
    return client;
  }

  private async closeClient(name: string): Promise<void> {
    const client = this.clients.get(name);
    this.clients.delete(name);
    await client?.then((open) => open.close()).catch(() => undefined);
  }

  private async headers(name: string): Promise<Record<string, string>> {
    const { label, signIn, isSignedOut } = await this.require(name);
    if (isSignedOut) throw new (await import('./connectorSignIn.js')).SignInNeeded(label);
    const isEnding =
      signIn?.expiresAt !== undefined && signIn.expiresAt - RENEW_AHEAD_MS < Date.now();
    if (isEnding && signIn.tokens?.refresh_token)
      await this.renew(name, bearer(signIn.tokens.access_token));
    const { headers, signIn: current } = await this.require(name);
    return { ...headers, ...bearer(current?.tokens?.access_token) };
  }

  /**
   * One renewal at a time: a refresh token is often good for a single use, so two
   * calls refused together must not both spend it.
   */
  private async renew(name: string, refused: Record<string, string>): Promise<void> {
    const running = this.renewals.get(name);
    if (running) return running;
    const renewal = (async () => {
      const { label, signIn } = await this.require(name);
      if (!signIn || bearer(signIn.tokens?.access_token).Authorization !== refused.Authorization)
        return;
      const { refreshSignIn, SignInNeeded } = await import('./connectorSignIn.js');
      try {
        await this.patch(name, { signIn: await refreshSignIn(label, signIn) }, signIn);
      } catch (error) {
        if (error instanceof SignInNeeded)
          await this.patch(name, { isSignedOut: true, signIn: undefined }, signIn);
        throw error;
      }
    })().finally(() => this.renewals.delete(name));
    this.renewals.set(name, renewal);
    return renewal;
  }

  /** Remembers why a service could not be used, and says it without its answer. */
  private async noteProblem(name: string, label: string, error: unknown): Promise<Error> {
    const [{ connectorProblem, isRefusedRequest }, { SignInNeeded }] = await Promise.all([
      import('./connectorClient.js'),
      import('./connectorSignIn.js'),
    ]);
    let problem = connectorProblem(label, error);
    const hasOwnToken = (await this.require(name)).headers !== undefined;
    if (error instanceof SignInNeeded && !hasOwnToken) {
      await this.patch(name, { isSignedOut: true });
    } else {
      if (error instanceof SignInNeeded)
        problem = `${label} no longer accepts its token. Remove it in Settings and connect it with a new one.`;
      if (!isRefusedRequest(error)) this.problems.set(name, problem);
    }
    return new Error(problem, { cause: error });
  }

  private async require(name: string): Promise<StoredConnector> {
    const connector = (await this.load()).find((candidate) => candidate.name === name);
    if (!connector) throw new Error('This service is no longer connected in DROIDEX.');
    return connector;
  }

  private load(): Promise<StoredConnector[]> {
    if (!this.connectors) {
      const reading = this.file.read();
      this.connectors = reading;
      reading.catch(() => {
        if (this.connectors === reading) this.connectors = undefined;
      });
    }
    return this.connectors;
  }

  /** Changes one connector, unless `from` was replaced by a newer sign-in or it is gone. */
  private patch(
    name: string,
    change: Partial<StoredConnector>,
    from?: StoredConnector['signIn'],
  ): Promise<void> {
    return this.save((connectors) =>
      connectors.map((connector) =>
        connector.name === name && (!from || connector.signIn === from)
          ? { ...connector, ...change }
          : connector,
      ),
    );
  }

  /** The file is written first, so nothing is used that a restart would lose. */
  private save(change: (connectors: StoredConnector[]) => StoredConnector[]): Promise<void> {
    const write = this.writes.then(async () => {
      const next = change(await this.load());
      await this.file.write(next);
      this.connectors = Promise.resolve(next);
    });
    this.writes = write.catch((error: unknown) => {
      console.warn('Could not save the connected services:', errMsg(error));
    });
    return write;
  }
}

const bearer = (token: string | undefined): Record<string, string> =>
  token ? { Authorization: `Bearer ${token}` } : {};

function serviceAddress(address: string): string {
  const written = address.trim();
  if (!URL.canParse(written)) throw new Error('Enter the full address, starting with https://.');
  const url = new URL(written);
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal))
    throw new Error('The address has to start with https://, unless it is on this Mac.');
  if (url.username || url.password)
    throw new Error('Leave the password out of the address and add it as a header.');
  url.hash = '';
  return url.href;
}

/** A name no preset, other connector or server of DROIDEX's own can be called. */
function freeName(label: string, stored: readonly StoredConnector[]): string {
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 20) || 'service';
  const taken = new Set([
    ...CONNECTOR_PRESETS.map(({ id }) => connectorServerName(id)),
    ...stored.map(({ name }) => name),
  ]);
  for (let number = 1; ; number += 1) {
    const name = connectorServerName(`my-${slug}${number === 1 ? '' : `-${String(number)}`}`);
    if (!taken.has(name)) return name;
  }
}

export const connectors = new Connectors(desktopConnectorsFile);
