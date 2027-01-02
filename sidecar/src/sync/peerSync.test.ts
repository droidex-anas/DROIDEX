import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { newTeammate, type Teammate } from '@droidex/protocol';
import { teammateSchema } from '@droidex/protocol/wire';
import { WebSocket, type RawData } from 'ws';
import {
  createInitialPeerSyncConfig,
  isTailscaleIpv4,
  loadPeerSyncConfig,
} from './peerSyncConfig.js';
import type {
  PeerArtifactBundle,
  PeerMemoryRow,
  PeerSessionBundle,
  PeerSyncHost,
  PeerWsMessage,
} from './peerSyncProtocol.js';
import { PeerSyncService } from './PeerSyncService.js';
import {
  encodeDroidSessionDir,
  mergeJsonlLines,
  mergeTranscriptFile,
  resolveSyncedTranscriptPath,
  sha256,
} from './transcriptMerge.js';

const SECRET = 'a-shared-secret-for-tests';
const SESSION = 'session-1';
const line = (id: string, text = id) => JSON.stringify({ type: 'message', id, text });

/** Stores that report every write back to the service, as the real ones do. */
class TestDevice implements PeerSyncHost {
  readonly teammates = new Map<string, Teammate>();
  readonly memories = new Map<string, PeerMemoryRow>();
  readonly artifacts = new Map<string, PeerArtifactBundle>();
  readonly objects = new Map<string, Buffer>();
  readonly service: PeerSyncService;
  readonly url: string;

  constructor(
    readonly id: string,
    private readonly dir: string,
    port: number,
    peerPort: number,
  ) {
    this.url = `http://127.0.0.1:${String(port)}`;
    this.service = new PeerSyncService(
      {
        enabled: true,
        deviceId: id,
        deviceName: id,
        bindHost: '127.0.0.1',
        port,
        secret: SECRET,
        peers: [{ url: `http://127.0.0.1:${String(peerPort)}` }],
      },
      this,
      join(dir, 'teammate-times.json'),
    );
  }

  private file(id: string) {
    return join(this.dir, `${id}.jsonl`);
  }

  lines(id = SESSION): string[] {
    const file = this.file(id);
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  }

  async write(...lines: string[]) {
    await mergeTranscriptFile(this.file(SESSION), lines);
    this.service.notifySessionChanged(SESSION);
  }

  setMemory(id: string, text: string, updated_at: number) {
    this.memories.set(id, { id, text, status: 'active', updated_at });
    this.service.notifyMemoriesChanged([id]);
  }

  setTeammate(teammate: Teammate) {
    this.teammates.set(teammate.id, teammate);
    this.service.notifyTeammatesChanged();
  }

  setArtifact(id: string, data: Buffer, updated_at: number) {
    const hash = sha256(data);
    this.objects.set(hash, data);
    this.artifacts.set(id, {
      artifact: { id, updated_at, title: id },
      tags: [],
      versions: [{ id: `${id}-v1`, version: 1 }],
      objectHashes: [hash],
    });
    this.service.notifyArtifactsChanged([id]);
  }

  listTeammates = () => Promise.resolve([...this.teammates.values()]);
  mergeTeammates = (incoming: readonly Teammate[]) => {
    for (const teammate of incoming) this.teammates.set(teammate.id, teammate);
    this.service.notifyTeammatesChanged();
    return Promise.resolve(true);
  };
  listMemoryDigests = () =>
    Promise.resolve(
      [...this.memories.values()].map(({ id, updated_at, status }) => ({
        id,
        updatedAt: updated_at,
        status: String(status),
      })),
    );
  readMemories = (ids: readonly string[]) =>
    Promise.resolve(ids.flatMap((id) => this.memories.get(id) ?? []));
  upsertMemories = (rows: readonly PeerMemoryRow[]) => {
    for (const row of rows) this.memories.set(row.id, row);
    this.service.notifyMemoriesChanged(rows.map(({ id }) => id));
    return Promise.resolve(rows.length);
  };
  listArtifactDigests = () =>
    Promise.resolve(
      [...this.artifacts.values()].map(({ artifact, versions }) => ({
        id: artifact.id,
        updatedAt: artifact.updated_at,
        versionCount: versions.length,
      })),
    );
  readArtifacts = (ids: readonly string[]) =>
    Promise.resolve(ids.flatMap((id) => this.artifacts.get(id) ?? []));
  upsertArtifacts = (bundles: readonly PeerArtifactBundle[]) => {
    for (const bundle of bundles) this.artifacts.set(bundle.artifact.id, bundle);
    this.service.notifyArtifactsChanged(bundles.map(({ artifact }) => artifact.id));
    return Promise.resolve(bundles.length);
  };
  hasObject = (hash: string) => Promise.resolve(this.objects.has(hash));
  readObject = (hash: string) => Promise.resolve(this.objects.get(hash));
  writeObject = (hash: string, data: Buffer) => {
    this.objects.set(hash, data);
    return Promise.resolve();
  };
  listSessionDigests = () => {
    const lines = this.lines();
    return Promise.resolve(
      lines.length === 0
        ? []
        : [
            {
              appSessionId: SESSION,
              providerSessionId: SESSION,
              updatedAt: 1,
              lineCount: lines.length,
              tailHash: sha256(lines.at(-1) ?? ''),
            },
          ],
    );
  };
  readSessionBundle = (appSessionId: string, fromLine: number) => {
    const lines = this.lines(appSessionId);
    return Promise.resolve(
      lines.length === 0
        ? undefined
        : {
            appSessionId,
            providerSessionId: appSessionId,
            summary: {},
            settings: {},
            fromLine,
            totalLines: lines.length,
            lines: lines.slice(fromLine),
          },
    );
  };
  ingestSessionDelta = async (bundle: PeerSessionBundle) => {
    const changed = await mergeTranscriptFile(this.file(bundle.appSessionId), bundle.lines);
    if (changed) this.service.notifySessionChanged(bundle.appSessionId);
    return changed;
  };
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

async function until(what: string, check: () => boolean): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
    await delay(20);
  }
}

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-peer-sync-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function pair(t: TestContext): Promise<[TestDevice, TestDevice]> {
  const [portA, portB] = [await freePort(), await freePort()];
  const a = new TestDevice('device-a', tempDir(t), portA, portB);
  const b = new TestDevice('device-b', tempDir(t), portB, portA);
  t.after(() => Promise.all([a.service.stop(), b.service.stop()]));
  await a.service.start();
  await b.service.start();
  await linked(a, b);
  return [a, b];
}

const linked = (a: TestDevice, b: TestDevice) =>
  until('both devices to connect', () =>
    [a, b].every(({ service }) =>
      service.status().peers.every(({ connected, deviceId }) => connected && deviceId),
    ),
  );

/** A third device that hears everything `device` broadcasts, pings and hellos aside. */
async function listen(t: TestContext, device: TestDevice) {
  const heard: PeerWsMessage[] = [];
  const socket = new WebSocket(`${device.url.replace('http', 'ws')}/sync/ws`, {
    headers: { authorization: `Bearer ${SECRET}` },
  });
  t.after(() => {
    socket.terminate();
  });
  socket.on('message', (raw: RawData) => {
    const message = JSON.parse((raw as Buffer).toString('utf8')) as PeerWsMessage;
    if (message.type !== 'hello' && message.type !== 'ping') heard.push(message);
  });
  await once(socket, 'open');
  const originDeviceId = `listener-of-${device.id}`;
  const hello = {
    protocolVersion: 1,
    deviceId: originDeviceId,
    deviceName: '',
    platform: '',
    startedAt: 0,
  } as const;
  const say = (message: PeerWsMessage) => {
    socket.send(JSON.stringify(message));
  };
  say({ type: 'hello', originDeviceId, hello });
  await until('the listener to be known', () =>
    device.service.status().connectedDeviceIds.includes(originDeviceId),
  );
  return { heard, say, originDeviceId };
}

const teammate = (id: string, about: string) =>
  teammateSchema.parse({ ...newTeammate([]), id, name: id, about });

test('a wrong or missing secret is refused on HTTP and WebSocket', async (t) => {
  const device = new TestDevice('device-a', tempDir(t), 0, await freePort());
  t.after(() => device.service.stop());
  await device.service.start();
  const base = `127.0.0.1:${String(device.service.status().port)}`;
  const refused: Record<string, string>[] = [{}, { authorization: 'Bearer wrong' }];
  for (const headers of refused) {
    for (const path of ['hello', 'manifest', `object/${'a'.repeat(64)}`, 'nowhere'])
      assert.equal((await fetch(`http://${base}/sync/${path}`, { headers })).status, 401);
    const post = { method: 'POST', headers, body: '{"ids":[]}' };
    assert.equal((await fetch(`http://${base}/sync/memories`, post)).status, 401);
    const socket = new WebSocket(`ws://${base}/sync/ws`, { headers });
    const [error] = (await once(socket, 'error')) as [Error];
    assert.match(error.message, /401/);
  }
  const headers = { authorization: `Bearer ${SECRET}` };
  const status = async (path: string, init?: RequestInit) =>
    (await fetch(`http://${base}/sync/${path}`, { headers, ...init })).status;
  assert.equal(await status('hello'), 200);
  assert.equal(await status('object/..%2f..%2fsecrets'), 400);
  assert.equal(await status(`object/${'a'.repeat(64)}`), 404);
  assert.equal(await status('session/x?fromLine=-1'), 400);
  assert.equal(await status('memories', { method: 'POST', body: '{"ids":1}' }), 400);
  const huge = 'x'.repeat(16 * 1024 * 1024 + 1);
  assert.equal(await status('memories', { method: 'POST', body: huge }), 413);
});

test('session lines go live both ways, once, and only the new ones', async (t) => {
  const [a, b] = await pair(t);
  const fromA = await listen(t, a);
  const fromB = await listen(t, b);

  await a.write(line('1'), line('2'));
  await until('B to have the first lines', () => b.lines().length === 2);
  await b.write(line('3'));
  await until('A to have the reply', () => a.lines().length === 3);
  await a.write(line('4'));
  await until('B to have the last line', () => b.lines().length === 4);
  await delay(500);

  assert.deepEqual(a.lines(), b.lines());
  const sent = (heard: PeerWsMessage[]) =>
    heard.map((message) => message.type === 'session.delta' && message.bundle.lines);
  assert.deepEqual(sent(fromA.heard), [[line('1'), line('2')], [line('4')]]);
  assert.deepEqual(sent(fromB.heard), [[line('3')]]);
});

test('a device that was away catches up on everything, and hands over its own changes', async (t) => {
  const [a, b] = await pair(t);
  await a.write(line('1'));
  a.setTeammate(teammate('scout', 'first'));
  await until('B to be in step', () => b.lines().length === 1 && b.teammates.has('scout'));
  await b.service.stop();
  await until('A to notice', () => !a.service.status().peers[0]?.connected);

  const file = Buffer.from([0, 255, 1, 254]);
  await a.write(line('2'), line('3'));
  a.setMemory('memory-a', 'from A', 10);
  a.setArtifact('artifact-a', file, 10);
  a.setTeammate(teammate('scout', 'edited while B was away'));
  a.setTeammate(teammate('writer', 'new'));
  await b.write(line('b1'));
  b.setMemory('memory-b', 'from B', 10);

  await b.service.start();
  await until('both to have all lines', () => a.lines().length === 4 && b.lines().length === 4);
  await until('the rest to arrive', () => a.memories.has('memory-b') && b.artifacts.size === 1);
  await until('the teammates to arrive', () => b.teammates.has('writer'));
  assert.deepEqual(b.lines().toSorted(), a.lines().toSorted());
  assert.deepEqual(b.memories.get('memory-a'), a.memories.get('memory-a'));
  assert.deepEqual(b.objects.get(sha256(file)), file);
  assert.equal(b.teammates.get('scout')?.about, 'edited while B was away');
  assert.equal(a.teammates.get('scout')?.about, 'edited while B was away');
});

test('replayed lines are kept once, and a gap is filled in order', async (t) => {
  const [a, b] = await pair(t);
  await a.write(line('1'), line('2'), line('3'));
  await until('B to have the lines', () => b.lines().length === 3);
  const { say } = await listen(t, b);
  const delta = (originDeviceId: string, fromLine: number, lines: string[]): PeerWsMessage => ({
    type: 'session.delta',
    originDeviceId,
    bundle: {
      appSessionId: SESSION,
      providerSessionId: SESSION,
      summary: {},
      settings: {},
      fromLine,
      totalLines: fromLine + lines.length,
      lines,
    },
  });
  const overlap = delta('device-a', 1, [line('2'), line('3'), line('4')]);
  say(overlap);
  say(overlap);
  await until('the new line', () => b.lines().length === 4);
  await delay(300);
  assert.deepEqual(
    b.lines(),
    ['1', '2', '3', '4'].map((id) => line(id)),
  );

  // A goes on without telling B, so the next delta starts past what B has.
  const all = ['1', '2', '3', '4', '5', '6', '7'].map((id) => line(id));
  await a.ingestSessionDelta({ ...(await a.readSessionBundle(SESSION, 0))!, lines: all });
  say(delta('device-a', 6, [line('7')]));
  await until('the gap to be filled', () => b.lines().length === 7);
  assert.deepEqual(b.lines(), all);
});

test('the newest memory wins, and a received one is not sent back', async (t) => {
  const [a, b] = await pair(t);
  const fromB = await listen(t, b);
  a.setMemory('m', 'older', 10);
  await until('B to have it', () => b.memories.get('m')?.text === 'older');
  a.setMemory('m', 'stale', 5);
  a.setArtifact('artifact', Buffer.from('file'), 10);
  a.setTeammate(teammate('scout', 'hi'));
  await until('the rest to arrive', () => b.artifacts.size === 1 && b.teammates.size === 1);
  await delay(300);
  assert.equal(b.memories.get('m')?.text, 'older');
  assert.deepEqual(fromB.heard, []);

  b.setMemory('m', 'newest', 20);
  await until('A to have the newest', () => a.memories.get('m')?.text === 'newest');
  const memory = { id: 'forged', updated_at: 99, status: 'active' };
  fromB.say({ type: 'memories.upsert', originDeviceId: 'device-b', memories: [memory] });
  await delay(200);
  assert.equal(b.memories.has('forged'), false, 'its own changes are ignored');
});

test('a synced transcript lands in the folder this device uses', (t) => {
  assert.equal(encodeDroidSessionDir('C:\\Users\\pan97\\My_App'), '-C-Users-pan97-My_App');
  assert.equal(encodeDroidSessionDir('C:\\Users\\pan97\\TJ Salta Project'), '-C-Users-pan97-TJ-Salta-Project');
  assert.equal(
    encodeDroidSessionDir('/Users/philipnora/Library/Application Support/DROIDEX/teammates/EngLead-7af4eb04'),
    '-Users-philipnora-Library-Application-Support-DROIDEX-teammates-EngLead-7af4eb04',
  );

  const here = tempDir(t);
  const roots = { sessionsRoot: join(here, 'sessions'), fallbackSyncedDir: join(here, 'synced') };
  const resolvePath = (input: Partial<Parameters<typeof resolveSyncedTranscriptPath>[0]>) =>
    resolveSyncedTranscriptPath({ providerSessionId: 'p1', ...roots, ...input });
  const inSessions = (cwd: string) =>
    join(roots.sessionsRoot, encodeDroidSessionDir(cwd), 'p1.jsonl');
  const teammateFolder = join(here, 'teammate');
  const botHomeFolder = join(here, 'bot');

  const existingPath = join(here, 'kept.jsonl');
  assert.equal(resolvePath({ existingPath, teammateFolder }), existingPath);
  assert.equal(resolvePath({ teammateFolder, cwd: here }), inSessions(teammateFolder));
  const bot = { botHomeFolder, sessionPurpose: 'bot' };
  assert.equal(resolvePath({ ...bot, cwd: here }), inSessions(botHomeFolder));
  assert.equal(resolvePath({ botHomeFolder, cwd: here }), inSessions(here));
  const fallback = join(roots.fallbackSyncedDir, 'p1.jsonl');
  const foreign =
    process.platform === 'win32' ? ['/Users', '/Users/philipnora'] : ['C:\\Users', 'C:\\'];
  for (const cwd of [...foreign, join(here, 'missing')])
    assert.equal(resolvePath({ cwd }), fallback);
  for (const providerSessionId of ['../escape', 'a/b', 'a\\b', 'c:x', '..', ''])
    assert.throws(() => resolvePath({ providerSessionId }), /cannot name a file/);
});

test('merging a transcript keeps its order and writes only what is new', async (t) => {
  const start = (id: string) => JSON.stringify({ type: 'session_start', id });
  const figures = (tokens: number) =>
    JSON.stringify({ type: 'agent_turn_figures', turnId: 't1', figures: { tokens } });
  const existing = [start('a'), line('1'), figures(1), '{"type":"note"}'];
  const incoming = [start('b'), line('2'), line('1', 'changed'), figures(2), ' {"type":"note"} '];
  assert.deepEqual(mergeJsonlLines(existing, incoming), [...existing, line('2')]);

  const file = join(tempDir(t), 'deep', 'session.jsonl');
  assert.equal(await mergeTranscriptFile(file, [line('1')], '{"model":"x"}'), true);
  assert.equal(await mergeTranscriptFile(file, [line('1')], '{"model":"x"}'), false);
  assert.equal(readFileSync(file, 'utf8'), `${line('1')}\n`);
  assert.equal(readFileSync(file.replace('.jsonl', '.settings.json'), 'utf8'), '{"model":"x"}');
});

test('the config accepts only loopback and Tailscale addresses unless told otherwise', async (t) => {
  for (const ip of ['100.64.0.0', '100.69.97.61', '100.127.255.255'])
    assert.equal(isTailscaleIpv4(ip), true, ip);
  for (const ip of ['100.63.255.255', '100.128.0.0', '10.0.0.1', '100.64.0', '100.64.0.256', '::1'])
    assert.equal(isTailscaleIpv4(ip), false, ip);

  const dir = tempDir(t);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'peer-sync.json');
  assert.equal(await loadPeerSyncConfig(path), undefined);
  const created = await createInitialPeerSyncConfig({ deviceName: 'PC' }, path);
  assert.equal(created.enabled, false);
  assert.equal(created.port, 41790);
  assert.deepEqual(await loadPeerSyncConfig(path), created);
  await assert.rejects(createInitialPeerSyncConfig({}, path), /EEXIST/);

  const load = (changes: object) => {
    writeFileSync(path, JSON.stringify({ ...created, ...changes }));
    return loadPeerSyncConfig(path);
  };
  for (const bindHost of ['0.0.0.0', '::', '192.168.1.5'])
    await assert.rejects(load({ bindHost }), /allowAnyBind/);
  for (const bindHost of ['127.0.0.1', '::1', '100.69.97.61'])
    assert.equal((await load({ bindHost }))?.bindHost, bindHost);
  assert.equal((await load({ bindHost: '0.0.0.0', allowAnyBind: true }))?.bindHost, '0.0.0.0');
  await assert.rejects(load({ secret: 'short' }), /secret/);
});
