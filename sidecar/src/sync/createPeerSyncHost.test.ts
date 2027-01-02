import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { newTeammate, type ServerEvent, type Teammate } from '@droidex/protocol';
import { LibraryService } from '../library/LibraryService.js';
import { SessionManager } from '../SessionManager.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { createPeerSyncHost } from './createPeerSyncHost.js';
import { PeerSyncService } from './PeerSyncService.js';
import { encodeDroidSessionDir, sha256 } from './transcriptMerge.js';

async function until(label: string, check: () => boolean | Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(25);
  }
  assert.fail(`timed out waiting for ${label}`);
}

test('createPeerSyncHost syncs real Library memories, artifacts+objects, teammates, and Droid chat live', async () => {
  const root = mkdtempSync(join(tmpdir(), 'droidex-host-sync-'));
  const homeA = join(root, 'home-a');
  const homeB = join(root, 'home-b');
  const dataA = join(root, 'data-a');
  const dataB = join(root, 'data-b');
  for (const d of [homeA, homeB, dataA, dataB]) mkdirSync(d, { recursive: true });

  const prevHome = process.env.HOME;
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  const prevHistory = process.env.DROIDEX_HISTORY_DIR;

  let libA: LibraryService | undefined;
  let libB: LibraryService | undefined;
  let mgrA: SessionManager | undefined;
  let mgrB: SessionManager | undefined;
  let syncA: PeerSyncService | undefined;
  let syncB: PeerSyncService | undefined;

  try {
    const cwdA = join(homeA, 'repo');
    mkdirSync(cwdA, { recursive: true });
    const chatId = 'chat-sync-e2e-1';
    const provId = 'prov-sync-e2e-1';
    const ts = 1_760_000_000_000;
    const sessionsRootA = join(homeA, '.factory', 'sessions');
    const sessionsRootB = join(homeB, '.factory', 'sessions');
    const transcriptA = join(sessionsRootA, encodeDroidSessionDir(cwdA), `${provId}.jsonl`);
    const transcriptB = join(sessionsRootB, encodeDroidSessionDir(cwdA), `${provId}.jsonl`);
    mkdirSync(dirname(transcriptA), { recursive: true });
    writeFileSync(
      transcriptA,
      [
        { type: 'session_start', id: provId, cwd: cwdA, sessionTitle: 'Live Sync Chat' },
        {
          id: 'm-1',
          type: 'message',
          timestamp: new Date(ts).toISOString(),
          message: { role: 'user', content: [{ type: 'text', text: 'Ping from PC' }] },
        },
        {
          id: 'm-2',
          type: 'message',
          timestamp: new Date(ts + 100).toISOString(),
          message: { role: 'assistant', content: [{ type: 'text', text: 'Pong on Mac' }] },
        },
      ]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n',
    );

    // Node A: real LibraryService + real SessionManager + real TeammateStore
    process.env.HOME = homeA;
    process.env.DROIDEX_USER_DATA_DIR = dataA;
    process.env.DROIDEX_HISTORY_DIR = join(dataA, 'history');
    libA = new LibraryService(dataA);
    const eventsA: ServerEvent[] = [];
    mgrA = new SessionManager((e) => eventsA.push(e));

    const savedMem = libA.memory.remember({
      scope: 'preference',
      kind: 'rule',
      text: 'Sync memories over Tailscale for $0/mo.',
      sourceKind: 'user',
    });
    const payload = Buffer.from('hello-tailscale-artifact-bytes', 'utf8');
    const savedArt = libA.saveArtifact({
      title: 'Tailscale Sync Brief',
      kind: 'doc',
      content: payload,
      mimeType: 'text/plain',
      ext: '.txt',
      tags: ['sync', 'tailscale'],
    });
    const tmA: Teammate = {
      ...newTeammate(),
      id: 'SyncLead-11111111',
      name: 'SyncLead',
      about: 'Runs peer sync checks',
      instructions: 'Verify live sync.',
    };
    await mgrA.teammates.save(tmA);

    await mgrA.applyPeerSessionSync({
      summary: sessionSummary({
        appSessionId: chatId,
        providerSessionId: provId,
        provider: 'droid',
        title: 'Live Sync Chat',
        cwd: cwdA,
        updatedAt: ts + 100,
      }),
      transcriptPath: transcriptA,
    });

    const secret = 'test-shared-secret-32-bytes-long!!';
    const hostA = createPeerSyncHost({
      manager: mgrA,
      library: libA,
      sessionsRoot: sessionsRootA,
      fallbackSyncedDir: join(dataA, 'provider-sessions', 'synced'),
      resolveTranscriptPath: (id) => (id === provId && existsSync(transcriptA) ? transcriptA : undefined),
    });
    syncA = new PeerSyncService(
      {
        enabled: true,
        deviceId: 'pc-node-a',
        deviceName: 'DESKTOP-KIVOKHT',
        bindHost: '127.0.0.1',
        port: 0,
        secret,
        peers: [],
      },
      hostA,
      join(dataA, 'stamps.json'),
    );
    await syncA.start();
    const portA = syncA.status().port;
    assert.ok(portA && portA > 0);

    // Node B: separate real LibraryService + real SessionManager + separate transcript root
    process.env.HOME = homeB;
    process.env.DROIDEX_USER_DATA_DIR = dataB;
    process.env.DROIDEX_HISTORY_DIR = join(dataB, 'history');
    libB = new LibraryService(dataB);
    let libBChanged = 0;
    libB.onChange(() => {
      libBChanged += 1;
    });
    let mergedTeammatesB: readonly Teammate[] = [];
    const eventsB: ServerEvent[] = [];
    mgrB = new SessionManager((e) => eventsB.push(e));

    const hostB = createPeerSyncHost({
      manager: mgrB,
      library: libB,
      sessionsRoot: sessionsRootB,
      fallbackSyncedDir: join(dataB, 'provider-sessions', 'synced'),
      resolveTranscriptPath: (id) => (id === provId && existsSync(transcriptB) ? transcriptB : undefined),
      onTeammatesMerged: (list) => {
        mergedTeammatesB = list;
      },
    });
    syncB = new PeerSyncService(
      {
        enabled: true,
        deviceId: 'mac-node-b',
        deviceName: 'MacBook-Pro',
        bindHost: '127.0.0.1',
        port: 0,
        secret,
        peers: [{ name: 'PC', url: `http://127.0.0.1:${String(portA)}` }],
      },
      hostB,
      join(dataB, 'stamps.json'),
    );
    await syncB.start();

    await until('Node B memory catch-up', () =>
      libB!.memory.list('active').some((m) => m.id === savedMem.entry.id),
    );
    await until('Node B artifact + object catch-up', () =>
      libB!.listArtifactSyncDigests().some((a) => a.id === savedArt.id),
    );
    await until('Node B teammate catch-up', () =>
      mergedTeammatesB.some((tm) => tm.id === tmA.id),
    );
    await until('Node B session catch-up', () =>
      eventsB.some((e) => e.type === 'session.updated' && e.session.appSessionId === chatId),
    );

    const expectedHash = sha256(payload);
    assert.equal(libB.hasSyncedObject(expectedHash), true);
    assert.deepEqual(libB.readSyncedObject(expectedHash), payload);
    assert.ok(libBChanged > 0, 'LibraryService fired live change notification on peer ingest');
    assert.equal(existsSync(transcriptB), true, 'Node B wrote its own transcript file');
    assert.ok(readFileSync(transcriptB, 'utf8').includes('Pong on Mac'));

    // Now append a live 3rd message on Node A and confirm Node B receives it live over WS
    appendFileSync(
      transcriptA,
      `${JSON.stringify({
        id: 'm-3',
        type: 'message',
        timestamp: new Date(ts + 500).toISOString(),
        message: { role: 'user', content: [{ type: 'text', text: 'Live delta 3' }] },
      })}\n`,
    );
    await mgrA.applyPeerSessionSync({
      summary: sessionSummary({
        appSessionId: chatId,
        providerSessionId: provId,
        provider: 'droid',
        title: 'Live Sync Chat',
        cwd: cwdA,
        updatedAt: ts + 500,
      }),
      transcriptPath: transcriptA,
    });
    syncA.notifySessionChanged(chatId);

    await until('Node B live session delta', () =>
      mgrB!.exportPeerSessionSummary(chatId)?.updatedAt === ts + 500,
    );
    assert.ok(readFileSync(transcriptB, 'utf8').includes('Live delta 3'));
  } finally {
    await syncB?.stop();
    await syncA?.stop();
    await mgrB?.shutdown();
    await mgrA?.shutdown();
    libB?.close();
    libA?.close();
    process.env.HOME = prevHome;
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
    if (prevHistory === undefined) delete process.env.DROIDEX_HISTORY_DIR;
    else process.env.DROIDEX_HISTORY_DIR = prevHistory;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
