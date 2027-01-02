import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RawData, WebSocket } from 'ws';
import { z } from 'zod';
import { isRecord, type Teammate } from '@droidex/protocol';
import { droidexHistoryDir } from '../droidexPaths.js';
import { errMsg } from '../errors.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { PeerSyncClient } from './PeerSyncClient.js';
import { PeerSyncServer } from './PeerSyncServer.js';
import { detectTailscaleIpv4, type PeerSyncConfig } from './peerSyncConfig.js';
import {
  PEER_JSON_LIMIT,
  peerTeammateDigestSchema,
  peerWsMessageSchema,
  type PeerArtifactBundle,
  type PeerHello,
  type PeerManifest,
  type PeerMemoryRow,
  type PeerSessionBundle,
  type PeerSessionDigest,
  type PeerSyncHost,
  type PeerTeammateDigest,
  type PeerWsMessage,
} from './peerSyncProtocol.js';
import { sha256, transcriptLineKey } from './transcriptMerge.js';

const SESSION_DEBOUNCE_MS = 150;
const HEARTBEAT_MS = 15_000;

export interface PeerSyncStatus {
  running: boolean;
  bindHost?: string;
  port?: number;
  /** Every device with an open connection, whichever side opened it. */
  connectedDeviceIds: string[];
  peers: { url: string; connected: boolean; deviceId?: string; lastError?: string }[];
}

/** What belongs to one start, so work left from an earlier one cannot touch the next. */
interface Run {
  abort: AbortController;
  bindHost: string;
  port: number;
  startedAt: number;
  server: PeerSyncServer;
  clients: PeerSyncClient[];
  links: Map<WebSocket, string>;
  queuedCatchUps: Set<PeerSyncClient>;
  sessionTimers: Map<string, NodeJS.Timeout>;
}

/** Keeps this device's teammates, library and sessions the same as its peers'. */
export class PeerSyncService {
  private run?: Run;
  private lifecycle = Promise.resolve();
  private work = Promise.resolve();
  /** How much of each session the peers were told, and a hash of its summary and settings. */
  private readonly cursors = new Map<string, { line: number; details?: string }>();
  /** Lines a peer sent since the last push of that session, which are not sent back. */
  private readonly received = new Map<string, Set<string>>();
  /** `updated_at` of each row a peer sent, so the store reporting it changed sends nothing. */
  private readonly receivedRows = new Map<string, number>();
  /** Teammates have no time of their own, so the last change of each is kept here. */
  private teammateStamps?: Map<string, PeerTeammateDigest>;
  private readonly announcedTeammates = new Map<string, string>();

  constructor(
    private readonly config: PeerSyncConfig,
    private readonly host: PeerSyncHost,
    private readonly teammateStampsPath = join(droidexHistoryDir(), 'peer-sync-teammates.json'),
  ) {}

  /** Safe to call again, such as once Tailscale has come up. */
  start(): Promise<void> {
    return this.inOrder(() => this.open());
  }

  stop(): Promise<void> {
    return this.inOrder(() => this.close());
  }

  status(): PeerSyncStatus {
    const { run } = this;
    return {
      running: run !== undefined,
      bindHost: run?.bindHost,
      port: run?.port,
      connectedDeviceIds: [...new Set(run?.links.values())],
      peers:
        run?.clients.map(({ url, connected, deviceId, lastError }) => ({
          url,
          connected,
          deviceId,
          lastError,
        })) ?? [],
    };
  }

  notifySessionChanged(appSessionId: string): void {
    const { run } = this;
    // A timer that is already set is left alone, so steady output still goes out.
    if (!run || run.sessionTimers.has(appSessionId)) return;
    const timer = setTimeout(() => {
      run.sessionTimers.delete(appSessionId);
      this.enqueue('send a session', () => this.pushSession(run, appSessionId));
    }, SESSION_DEBOUNCE_MS);
    timer.unref();
    run.sessionTimers.set(appSessionId, timer);
  }

  notifyMemoriesChanged(ids: readonly string[]): void {
    this.enqueue('send memories', async (run) => {
      const memories = (await this.host.readMemories(ids)).filter(
        (row) => this.receivedRows.get(`memory:${row.id}`) !== row.updated_at,
      );
      if (memories.length > 0) this.broadcast(run, { ...this.from('memories.upsert'), memories });
    });
  }

  notifyArtifactsChanged(ids: readonly string[]): void {
    this.enqueue('send artifacts', async (run) => {
      const artifacts = (await this.host.readArtifacts(ids)).filter(
        ({ artifact }) => this.receivedRows.get(`artifact:${artifact.id}`) !== artifact.updated_at,
      );
      if (artifacts.length > 0)
        this.broadcast(run, { ...this.from('artifacts.upsert'), artifacts });
    });
  }

  notifyTeammatesChanged(): void {
    this.enqueue('send teammates', async (run) => {
      await this.stampTeammates();
      const teammates = (await this.host.listTeammates()).filter(
        (teammate) => this.announcedTeammates.get(teammate.id) !== teammateHash(teammate),
      );
      if (teammates.length === 0) return;
      this.announce(teammates);
      this.broadcast(run, { ...this.from('teammates.upsert'), teammates: [...teammates] });
    });
  }

  private inOrder(step: () => Promise<void>): Promise<void> {
    const done = this.lifecycle.then(step);
    this.lifecycle = done.catch(() => undefined);
    return done;
  }

  private async open(): Promise<void> {
    if (this.run || !this.config.enabled) return;
    const bindHost = this.config.bindHost ?? detectTailscaleIpv4();
    if (!bindHost) {
      console.warn('Peer sync stays off: this device has no Tailscale address.');
      return;
    }
    // What was here before the start reaches a peer when it catches up.
    for (const { appSessionId, lineCount } of await this.host.listSessionDigests())
      this.cursors.set(appSessionId, { line: lineCount });
    await this.stampTeammates();
    this.announce(await this.host.listTeammates());

    const startedAt = Date.now();
    const abort = new AbortController();
    const server = new PeerSyncServer({
      bindHost,
      port: this.config.port,
      secret: this.config.secret,
      host: this.host,
      hello: () => this.hello(startedAt),
      manifest: () => this.manifest(),
      onSocket: (socket) => {
        this.attach(run, socket);
      },
    });
    const run: Run = {
      abort,
      bindHost,
      port: this.config.port,
      startedAt,
      server,
      clients: this.config.peers.map(({ url }) => {
        const client: PeerSyncClient = new PeerSyncClient(
          url,
          this.config.secret,
          abort.signal,
          (socket) => {
            this.attach(run, socket, client);
          },
        );
        return client;
      }),
      links: new Map(),
      queuedCatchUps: new Set(),
      sessionTimers: new Map(),
    };
    run.port = await server.listen();
    this.run = run;
    for (const client of run.clients) client.connect();
  }

  private async close(): Promise<void> {
    const { run } = this;
    if (!run) return;
    this.run = undefined;
    run.abort.abort();
    for (const timer of run.sessionTimers.values()) clearTimeout(timer);
    await run.server.close();
    await this.work;
    this.received.clear();
  }

  /** Changes to the stores happen one at a time, and not after the run has ended. */
  private enqueue(what: string, step: (run: Run) => Promise<void>): void {
    const { run } = this;
    if (!run) return;
    this.work = this.work.then(async () => {
      if (run.abort.signal.aborted) return;
      try {
        await step(run);
      } catch (error) {
        if (!run.abort.signal.aborted) console.error(`Peer sync could not ${what}:`, error);
      }
    });
  }

  private from<T extends PeerWsMessage['type']>(type: T) {
    return { type, originDeviceId: this.config.deviceId };
  }

  private hello(startedAt: number): PeerHello {
    const { deviceId, deviceName } = this.config;
    return { protocolVersion: 1, deviceId, deviceName, platform: process.platform, startedAt };
  }

  /** Not queued: two devices that wait for each other's manifest would never finish. */
  private async manifest(): Promise<PeerManifest> {
    const [teammates, memories, artifacts, sessions] = await Promise.all([
      this.stampTeammates(),
      this.host.listMemoryDigests(),
      this.host.listArtifactDigests(),
      this.host.listSessionDigests(),
    ]);
    return {
      deviceId: this.config.deviceId,
      generatedAt: Date.now(),
      teammates: [...teammates.values()],
      memories,
      artifacts,
      sessions,
    };
  }

  /** Takes over an open socket. `client` is set when this device opened it. */
  private attach(run: Run, socket: WebSocket, client?: PeerSyncClient): void {
    let heard = true;
    // A device that went to sleep leaves its socket open.
    const heartbeat = setInterval(() => {
      if (!heard) {
        socket.terminate();
        return;
      }
      heard = false;
      send(socket, this.from('ping'));
    }, HEARTBEAT_MS);
    heartbeat.unref();
    socket.on('message', (raw) => {
      heard = true;
      const message = parseMessage(raw);
      if (message && message.originDeviceId !== this.config.deviceId)
        this.receive(run, socket, message, client);
    });
    // `close` always follows, and without a listener the error would end the process.
    socket.on('error', () => undefined);
    socket.on('close', () => {
      clearInterval(heartbeat);
      run.links.delete(socket);
    });
    send(socket, { ...this.from('hello'), hello: this.hello(run.startedAt) });
  }

  private receive(
    run: Run,
    socket: WebSocket,
    message: PeerWsMessage,
    client: PeerSyncClient | undefined,
  ): void {
    const origin = message.originDeviceId;
    const source = run.clients.find(({ deviceId }) => deviceId === origin);
    switch (message.type) {
      case 'hello':
        run.links.set(socket, origin);
        if (!client) return;
        client.accepted(origin);
        // What was sent the other way while this socket was down is lost too.
        send(socket, this.from('manifest.request'));
        this.catchUp(run, client);
        return;
      case 'manifest.request':
        if (source?.connected) this.catchUp(run, source);
        // It can be reached again, so the peers still waiting to retry need not wait.
        else for (const waiting of run.clients) waiting.connect();
        return;
      case 'session.delta':
        this.enqueue('take a session', () => this.takeDelta(message.bundle, source));
        return;
      case 'memories.upsert':
        this.enqueue('take memories', () => this.takeMemories(message.memories));
        return;
      case 'artifacts.upsert':
        // Without a source the files cannot be fetched; connecting to it catches up.
        if (source)
          this.enqueue('take artifacts', () => this.takeArtifacts(message.artifacts, source));
        return;
      case 'teammates.upsert':
        this.enqueue('take teammates', () => this.takeTeammates(message.teammates));
        return;
      case 'ping':
        send(socket, this.from('pong'));
        return;
      case 'pong':
        return;
    }
  }

  private catchUp(run: Run, client: PeerSyncClient): void {
    if (run.queuedCatchUps.has(client)) return;
    run.queuedCatchUps.add(client);
    this.enqueue('read what changed on a peer', async () => {
      run.queuedCatchUps.delete(client);
      const theirs = await client.manifest();
      const mine = await this.manifest();
      this.enqueue('catch up on teammates', () => this.pullTeammates(client, theirs, mine));
      this.enqueue('catch up on memories', async () => {
        const ids = newerIds(theirs.memories, mine.memories);
        if (ids.length > 0) await this.takeMemories(await client.memories(ids));
      });
      this.enqueue('catch up on artifacts', async () => {
        const ids = newerIds(theirs.artifacts, mine.artifacts);
        if (ids.length > 0) await this.takeArtifacts(await client.artifacts(ids), client);
      });
      const sessions = new Map(mine.sessions.map((digest) => [digest.appSessionId, digest]));
      for (const digest of theirs.sessions) {
        const own = sessions.get(digest.appSessionId);
        const same = own?.lineCount === digest.lineCount && own.tailHash === digest.tailHash;
        if (same && digest.updatedAt <= own.updatedAt) continue;
        this.enqueue('catch up on a session', () => this.pullSession(client, digest, own));
      }
    });
  }

  private async pullSession(
    client: PeerSyncClient,
    theirs: Pick<PeerSessionDigest, 'appSessionId' | 'lineCount' | 'updatedAt'>,
    mine?: Pick<PeerSessionDigest, 'lineCount' | 'updatedAt'>,
  ): Promise<void> {
    const id = theirs.appSessionId;
    let page: PeerSessionBundle | undefined;
    const lastShared = mine ? Math.min(theirs.lineCount, mine.lineCount) - 1 : -1;
    if (mine && lastShared >= 0) {
      const theirPage = await client.session(id, lastShared);
      const ownLine = (await this.host.readSessionBundle(id, lastShared))?.lines[0];
      const theirLine = theirPage.lines[0];
      const inStep =
        ownLine !== undefined &&
        theirLine !== undefined &&
        transcriptLineKey(ownLine) === transcriptLineKey(theirLine);
      if (inStep) {
        if (theirs.lineCount <= mine.lineCount && theirs.updatedAt <= mine.updatedAt) return;
        page = theirPage;
      }
    }
    // Both wrote while apart, so any line can be missing here.
    page ??= await client.session(id, 0);
    for (;;) {
      await this.takeSession(page);
      const next = page.fromLine + page.lines.length;
      if (page.lines.length === 0 || next >= page.totalLines) return;
      page = await client.session(id, next);
    }
  }

  private async takeDelta(
    bundle: PeerSessionBundle,
    source: PeerSyncClient | undefined,
  ): Promise<void> {
    const { appSessionId, fromLine, totalLines } = bundle;
    const own = await this.host.readSessionBundle(appSessionId, Number.MAX_SAFE_INTEGER);
    const lineCount = own?.totalLines ?? 0;
    if (fromLine <= lineCount) {
      await this.takeSession(bundle);
      return;
    }
    // Lines before these never arrived; adding these first would put them out of order.
    if (!source) throw new Error('Earlier lines are missing and the sender is not a saved peer.');
    await this.pullSession(
      source,
      { appSessionId, lineCount: totalLines, updatedAt: Infinity },
      { lineCount, updatedAt: 0 },
    );
  }

  private async takeSession(bundle: PeerSessionBundle): Promise<void> {
    const { appSessionId } = bundle;
    const received = this.received.get(appSessionId) ?? new Set();
    for (const line of bundle.lines) received.add(transcriptLineKey(line));
    this.received.set(appSessionId, received);
    await this.host.ingestSessionDelta(bundle);
    // Moves the cursor past these lines, and sends any written here meanwhile.
    this.notifySessionChanged(appSessionId);
  }

  private async pushSession(run: Run, appSessionId: string): Promise<void> {
    const received = this.received.get(appSessionId);
    this.received.delete(appSessionId);
    const cursor = this.cursors.get(appSessionId);
    const bundle = await this.host.readSessionBundle(appSessionId, cursor?.line ?? 0);
    if (!bundle) return;
    const lines = received
      ? bundle.lines.filter((line) => !received.has(transcriptLineKey(line)))
      : bundle.lines;
    const details = sha256(JSON.stringify([bundle.summary, bundle.settings, bundle.settingsJson]));
    this.cursors.set(appSessionId, { line: bundle.totalLines, details });
    if (lines.length > 0 || (!received && details !== cursor?.details))
      this.broadcast(run, { ...this.from('session.delta'), bundle: { ...bundle, lines } });
  }

  private async takeMemories(rows: readonly PeerMemoryRow[]): Promise<void> {
    const ids = new Set(newerIds(rows.map(rowDigest), await this.host.listMemoryDigests()));
    const newer = rows.filter(({ id }) => ids.has(id));
    if (newer.length === 0) return;
    for (const { id, updated_at } of newer) this.receivedRows.set(`memory:${id}`, updated_at);
    await this.host.upsertMemories(newer);
  }

  private async takeArtifacts(
    bundles: readonly PeerArtifactBundle[],
    source: PeerSyncClient,
  ): Promise<void> {
    const digests = bundles.map(({ artifact }) => rowDigest(artifact));
    const ids = new Set(newerIds(digests, await this.host.listArtifactDigests()));
    for (const bundle of bundles) {
      const { id, updated_at } = bundle.artifact;
      if (!ids.has(id)) continue;
      try {
        for (const hash of bundle.objectHashes)
          if (!(await this.host.hasObject(hash)))
            await this.host.writeObject(hash, await source.object(hash));
        this.receivedRows.set(`artifact:${id}`, updated_at);
        await this.host.upsertArtifacts([bundle]);
      } catch (error) {
        // One file that cannot be fetched must not hold back the others.
        console.error(`Peer sync could not take artifact ${id}: ${errMsg(error)}`);
      }
    }
  }

  private async pullTeammates(
    client: PeerSyncClient,
    theirs: PeerManifest,
    mine: PeerManifest,
  ): Promise<void> {
    const own = new Map(mine.teammates.map((digest) => [digest.id, digest]));
    const wanted = new Map<string, PeerTeammateDigest>();
    for (const digest of theirs.teammates) {
      const saved = own.get(digest.id);
      if (saved?.hash === digest.hash) continue;
      const age = (digest.updatedAt ?? 0) - (saved?.updatedAt ?? 0);
      if (!saved || age > 0) wanted.set(digest.id, digest);
      else if (age === 0)
        console.warn(
          `Teammate ${digest.id} differs on ${theirs.deviceId} and neither copy is known to be newer. Both stay until one is edited.`,
        );
    }
    if (wanted.size === 0) return;
    const teammates = (await client.teammates()).filter(({ id }) => wanted.has(id));
    await this.takeTeammates(teammates, (id) => wanted.get(id)?.updatedAt);
  }

  private async takeTeammates(
    incoming: readonly Teammate[],
    changedAt: (id: string) => number | undefined = () => Date.now(),
  ): Promise<void> {
    await this.host.mergeTeammates(incoming);
    const ids = new Set(incoming.map(({ id }) => id));
    const saved = (await this.host.listTeammates()).filter(({ id }) => ids.has(id));
    this.announce(saved);
    const stamps = new Map(this.teammateStamps);
    for (const teammate of saved) {
      const { id } = teammate;
      stamps.set(id, { id, hash: teammateHash(teammate), updatedAt: changedAt(id) });
    }
    await this.saveTeammateStamps(stamps);
  }

  private announce(teammates: readonly Teammate[]): void {
    for (const teammate of teammates)
      this.announcedTeammates.set(teammate.id, teammateHash(teammate));
  }

  /** Notes the time of every teammate that changed since the last look. */
  private async stampTeammates(): Promise<Map<string, PeerTeammateDigest>> {
    this.teammateStamps ??= await this.loadTeammateStamps();
    const known = this.teammateStamps;
    const teammates = await this.host.listTeammates();
    const stamps = new Map<string, PeerTeammateDigest>();
    for (const teammate of teammates) {
      const { id } = teammate;
      const hash = teammateHash(teammate);
      const saved = known?.get(id);
      const updatedAt = known ? Date.now() : undefined;
      stamps.set(id, saved?.hash === hash ? saved : { id, hash, updatedAt });
    }
    const unchanged =
      known?.size === stamps.size && [...stamps].every(([id, stamp]) => known.get(id) === stamp);
    if (!unchanged) await this.saveTeammateStamps(stamps);
    return stamps;
  }

  private async loadTeammateStamps(): Promise<Map<string, PeerTeammateDigest> | undefined> {
    try {
      const text = await readFile(this.teammateStampsPath, 'utf8');
      const saved = z.array(peerTeammateDigestSchema).parse(JSON.parse(text));
      return new Map(saved.map((digest) => [digest.id, digest]));
    } catch (error) {
      if (!(isRecord(error) && error.code === 'ENOENT'))
        console.warn(`Peer sync lost its teammate times: ${errMsg(error)}`);
      return undefined;
    }
  }

  private async saveTeammateStamps(stamps: Map<string, PeerTeammateDigest>): Promise<void> {
    this.teammateStamps = stamps;
    await writeFileAtomically(this.teammateStampsPath, `${JSON.stringify([...stamps.values()])}\n`);
  }

  private broadcast(run: Run, message: PeerWsMessage): void {
    const open = [...run.links].filter(([socket]) => socket.readyState === socket.OPEN);
    // Two devices that list each other have two sockets, and one is enough.
    const sockets = new Map(open.map(([socket, deviceId]) => [deviceId, socket])).values();
    let data = JSON.stringify(message);
    // Too big for a socket message, but the peer can read it page by page.
    if (Buffer.byteLength(data) > PEER_JSON_LIMIT)
      data = JSON.stringify(this.from('manifest.request'));
    for (const socket of sockets) socket.send(data);
  }
}

const rowDigest = ({ id, updated_at }: { id: string; updated_at: number }) => ({
  id,
  updatedAt: updated_at,
});

/** Last writer wins: the rows that are missing here or changed later there. */
function newerIds(
  theirs: readonly { id: string; updatedAt: number }[],
  mine: readonly { id: string; updatedAt: number }[],
): string[] {
  const own = new Map(mine.map(({ id, updatedAt }) => [id, updatedAt]));
  return theirs
    .filter(({ id, updatedAt }) => updatedAt > (own.get(id) ?? -Infinity))
    .map(({ id }) => id);
}

const teammateHash = (teammate: Teammate) => sha256(JSON.stringify(teammate));

function send(socket: WebSocket, message: PeerWsMessage): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

function parseMessage(raw: RawData): PeerWsMessage | undefined {
  try {
    // Without a binaryType of its own, ws hands over a Buffer.
    return peerWsMessageSchema.parse(JSON.parse((raw as Buffer).toString('utf8')));
  } catch (error) {
    console.warn(`Peer sync ignored an unreadable message: ${errMsg(error)}`);
    return undefined;
  }
}
