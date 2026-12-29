import { randomUUID } from 'node:crypto';
import {
  CONNECTOR_PRESETS,
  connectorServerName,
  type ConnectorInput,
  type ConnectorPreset,
} from '@droidex/protocol';

import { errMsg } from '../errors.js';
import type { ConnectorClient } from './connectorClient.js';
import { ConnectorFault } from './connectorFault.js';
import {
  desktopConnectorsFile,
  type ConnectorsFile,
  type ConnectorTool,
  type StoredConnector,
} from './connectorsFile.js';
import type { RemoteServer } from './sharedServers.js';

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
const ENDED =
  'The user disconnected this service or signed in to it again, so this chat’s tools for it have ended. A new chat has it if it is still connected.';

/** A connector as it stands, with nothing in it that is secret. */
export interface ConnectorState {
  /** The connection it is now, which the next sign-in ends. */
  id: string;
  name: string;
  label: string;
  preset?: ConnectorPreset;
  url: string;
  tools: readonly ConnectorTool[];
  state: 'connected' | 'signed-out' | 'signing-in' | 'unreachable';
  problem?: string;
}

type OpenUrl = (url: string, name: string) => void;
/** What is about to be connected. Its id comes once it is. */
type NewConnector = Omit<StoredConnector, 'id'>;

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
 * Settings speaks of a connector by its name; everything else by its connection's id.
 */
export class Connectors {
  private connectors?: Promise<StoredConnector[]>;
  private writes: Promise<void> = Promise.resolve();
  private readonly clients = new Map<string, Promise<ConnectorClient>>();
  private readonly renewals = new Map<string, Promise<void>>();
  private readonly signIns = new Map<string, { label: string; controller: AbortController }>();
  private readonly problems = new Map<string, string>();
  private readonly lives = new Map<string, AbortController>();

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
          id: '',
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
    const { id, name, label, preset, url, tools, isSignedOut } = connector;
    const problem = this.problems.get(id);
    let state: ConnectorState['state'] = problem ? 'unreachable' : 'connected';
    if (isSignedOut) state = 'signed-out';
    if (this.signIns.has(name)) state = 'signing-in';
    return { id, name, label, preset, url, tools, state, ...(problem ? { problem } : {}) };
  }

  /** Reads the file again after it could not be read, and asks every service for its tools. */
  async check(): Promise<void> {
    const stored = await this.load();
    await Promise.all(
      stored
        .filter(({ isSignedOut }) => !isSignedOut)
        .map(({ id }) => this.readTools(id).catch(() => undefined)),
    );
  }

  /** The connection that reaches this server of the user's settings, with the same access. */
  async connectionTo(server: RemoteServer): Promise<ConnectorState | undefined> {
    const address = new URL(server.url);
    address.hash = '';
    const known = (await this.load()).find(
      ({ url, headers }) => url === address.href && sameHeaders(headers, headersOf(server)),
    );
    return known && this.stateOf(known);
  }

  /**
   * Connects DROIDEX itself to a server of the user's settings. `beforeAdded` is awaited
   * once it is signed in and before any chat can be given it.
   */
  async addServer(
    server: RemoteServer,
    openUrl: OpenUrl,
    beforeAdded: (name: string) => Promise<void>,
  ): Promise<string> {
    const label = server.name.charAt(0).toUpperCase() + server.name.slice(1);
    const connector = this.newConnector(
      { name: label, url: server.url, headers: headersOf(server) },
      await this.load(),
    );
    await this.connect(
      { ...connector, ...(server.type === 'sse' ? { transport: 'sse' } : {}) },
      openUrl,
      beforeAdded,
    );
    return connector.name;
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
    const connector = (await this.load()).find((candidate) => candidate.name === name);
    if (!connector) throw new ConnectorFault('This service is no longer connected in DROIDEX.');
    await this.connect(connector, openUrl);
  }

  cancelSignIn(name: string): void {
    this.signIns.get(name)?.controller.abort();
  }

  async remove(name: string): Promise<void> {
    this.cancelSignIn(name);
    await this.replace(name);
  }

  /** Aborts when this connection ends, and throws if it already has. */
  async life(id: string): Promise<AbortSignal> {
    const life = this.lives.get(id) ?? new AbortController();
    this.lives.set(id, life);
    try {
      await this.require(id);
    } catch (error) {
      this.lives.delete(id);
      throw error;
    }
    return life.signal;
  }

  /** What the service says of this tool now, which may have changed since a chat was given it. */
  async currentTool(id: string, { remoteName }: ConnectorTool): Promise<ConnectorTool> {
    const { label, tools } = await this.require(id);
    const tool = tools.find((candidate) => candidate.remoteName === remoteName);
    if (!tool) throw new ConnectorFault(`${label} does not offer this any more.`);
    return tool;
  }

  async call(id: string, tool: ConnectorTool, input: Record<string, unknown>, signal: AbortSignal) {
    try {
      const client = await this.client(id);
      const result = await client.call(tool.remoteName, input, signal);
      this.problems.delete(id);
      return result;
    } catch (error) {
      signal.throwIfAborted();
      throw await this.noteProblem(id, error);
    }
  }

  private newConnector(input: ConnectorInput, stored: readonly StoredConnector[]): NewConnector {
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

  private async connect(
    connector: NewConnector,
    openUrl: OpenUrl,
    beforeAdded?: (name: string) => Promise<void>,
  ): Promise<void> {
    const { name, label } = connector;
    if (this.signIns.has(name)) throw new Error(`${label} is already waiting for you to sign in.`);
    const controller = new AbortController();
    this.signIns.set(name, { label, controller });
    try {
      const connected = await this.reach(connector, openUrl, controller.signal);
      controller.signal.throwIfAborted();
      await beforeAdded?.(name);
      controller.signal.throwIfAborted();
      await this.replace(name, { ...connected, id: randomUUID() });
    } catch (error) {
      if (controller.signal.aborted)
        throw new ConnectorFault('The sign-in was cancelled.', { cause: error });
      const { connectorProblem } = await import('./connectorClient.js');
      throw new Error(connectorProblem(label, error), { cause: error });
    } finally {
      this.signIns.delete(name);
    }
  }

  /** Takes `next` in place of what has this name, whose chats, cards and calls end with it. */
  private async replace(name: string, next?: StoredConnector): Promise<void> {
    let ended: StoredConnector[] = [];
    await this.save((connectors) => {
      ended = connectors.filter((connector) => connector.name === name);
      return [
        ...connectors.filter((connector) => connector.name !== name),
        ...(next ? [next] : []),
      ];
    });
    for (const { id } of ended) {
      this.lives.get(id)?.abort(new ConnectorFault(ENDED));
      this.lives.delete(id);
      this.problems.delete(id);
      await this.closeClient(id);
    }
  }

  /** The connector with its access and tools. A service that needs no sign-in is asked no further. */
  private async reach(
    connector: NewConnector,
    openUrl: OpenUrl,
    signal: AbortSignal,
  ): Promise<NewConnector> {
    const [{ ConnectorClient: Client }, { signInWithBrowser, SignInNeeded }, { usableTools }] =
      await Promise.all([
        import('./connectorClient.js'),
        import('./connectorSignIn.js'),
        import('./connectorTools.js'),
      ]);
    const { label, url, transport, headers = {}, preset, ownClient } = connector;
    const read = async (access: Record<string, string>) => {
      const client = new Client(label, url, { headers: () => Promise.resolve(access) }, transport);
      try {
        return usableTools(connector.name, await client.listTools());
      } finally {
        await client.close();
      }
    };
    let { challenge } = connector;
    try {
      const tools = await read(headers);
      // Some list their tools to anyone, and only a call shows that nobody signed in.
      if (!preset && !ownClient && !challenge)
        return { ...connector, tools, signIn: undefined, isSignedOut: undefined };
    } catch (error) {
      if (!(error instanceof SignInNeeded)) throw error;
      if (Object.keys(headers).length > 0)
        throw new ConnectorFault(`${label} did not accept the token or headers.`, { cause: error });
      challenge = { ...challenge, ...error.challenge };
    }
    challenge ??= {};
    const signIn = await signInWithBrowser(
      connector,
      challenge,
      (address) => {
        openUrl(address, connector.name);
      },
      signal,
    );
    const tools = await read(bearer(signIn.tokens?.access_token));
    return { ...connector, challenge, signIn, tools, isSignedOut: undefined };
  }

  /** Asks the service for its tools again, and throws why it could not be reached. */
  async readTools(id: string): Promise<void> {
    try {
      const [client, { usableTools }] = await Promise.all([
        this.client(id),
        import('./connectorTools.js'),
      ]);
      const { name } = await this.require(id);
      const tools = usableTools(name, await client.listTools());
      this.problems.delete(id);
      await this.patch(id, { tools });
    } catch (error) {
      throw await this.noteProblem(id, error);
    }
  }

  private client(id: string): Promise<ConnectorClient> {
    const open = this.clients.get(id);
    if (open) return open;
    const client = (async () => {
      const { ConnectorClient: Client } = await import('./connectorClient.js');
      const { label, url, transport, signIn } = await this.require(id);
      const access = {
        headers: () => this.headers(id),
        ...(signIn ? { renew: (refused: Record<string, string>) => this.renew(id, refused) } : {}),
      };
      return new Client(label, url, access, transport);
    })();
    this.clients.set(id, client);
    client.catch(() => this.clients.delete(id));
    return client;
  }

  private async closeClient(id: string): Promise<void> {
    const client = this.clients.get(id);
    this.clients.delete(id);
    await client?.then((open) => open.close()).catch(() => undefined);
  }

  private async headers(id: string): Promise<Record<string, string>> {
    const { label, signIn, isSignedOut } = await this.require(id);
    if (isSignedOut) throw new (await import('./connectorSignIn.js')).SignInNeeded(label);
    const isEnding =
      signIn?.expiresAt !== undefined && signIn.expiresAt - RENEW_AHEAD_MS < Date.now();
    if (isEnding && signIn.tokens?.refresh_token)
      await this.renew(id, bearer(signIn.tokens.access_token));
    const { headers, signIn: current } = await this.require(id);
    return { ...headers, ...bearer(current?.tokens?.access_token) };
  }

  /**
   * One renewal at a time: a refresh token is often good for a single use, so two
   * calls refused together must not both spend it.
   */
  private async renew(id: string, refused: Record<string, string>): Promise<void> {
    const running = this.renewals.get(id);
    if (running) return running;
    const renewal = (async () => {
      const { label, signIn } = await this.require(id);
      if (!signIn || bearer(signIn.tokens?.access_token).Authorization !== refused.Authorization)
        return;
      const { refreshSignIn, SignInNeeded } = await import('./connectorSignIn.js');
      try {
        const renewed = await refreshSignIn(label, signIn, await this.life(id));
        await this.patch(id, { signIn: renewed });
      } catch (error) {
        if (error instanceof SignInNeeded)
          await this.patch(id, { isSignedOut: true, signIn: undefined });
        throw error;
      }
    })().finally(() => this.renewals.delete(id));
    this.renewals.set(id, renewal);
    return renewal;
  }

  /** Remembers why a service could not be used, and says it without its answer. */
  private async noteProblem(id: string, error: unknown): Promise<Error> {
    const [{ connectorProblem, isRefusedRequest }, { SignInNeeded }] = await Promise.all([
      import('./connectorClient.js'),
      import('./connectorSignIn.js'),
    ]);
    const { label, headers, challenge } = await this.require(id);
    let problem = connectorProblem(label, error);
    if (error instanceof SignInNeeded && !headers) {
      await this.patch(id, { isSignedOut: true, challenge: { ...challenge, ...error.challenge } });
    } else {
      if (error instanceof SignInNeeded)
        problem = `${label} no longer accepts its token. Remove it in Settings and connect it with a new one.`;
      if (!isRefusedRequest(error)) this.problems.set(id, problem);
    }
    return new ConnectorFault(problem, { cause: error });
  }

  private async require(id: string): Promise<StoredConnector> {
    const connector = (await this.load()).find((candidate) => candidate.id === id);
    if (!connector) throw new ConnectorFault(ENDED);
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

  /** Changes one connection, unless it has ended. */
  private patch(id: string, change: Partial<StoredConnector>): Promise<void> {
    return this.save((connectors) =>
      connectors.map((connector) =>
        connector.id === id ? { ...connector, ...change } : connector,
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

export const headersOf = ({ headers }: RemoteServer) =>
  Object.fromEntries(headers.map(({ name, value }) => [name, value]));

function sameHeaders(a: Record<string, string> = {}, b: Record<string, string>): boolean {
  // Headers would refuse a broken value with an error that repeats it.
  const written = (headers: Record<string, string>) =>
    JSON.stringify(
      Object.entries(headers)
        .map(([name, value]) => [name.toLowerCase(), value.trim()])
        .sort(),
    );
  return written(a) === written(b);
}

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
