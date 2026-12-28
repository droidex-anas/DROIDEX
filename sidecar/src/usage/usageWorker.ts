import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync, watch, type FSWatcher } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isRecord } from '@droidex/protocol';

import type { RemoteUsageSync, UsageSyncState } from '../../../packages/remote/src/usage.js';
import { rest, restAfterPass } from './backgroundPace.js';
import { DroidSettingsIngest, droidSettingsRoots } from './DroidSettingsIngest.js';
import { OpenCodeIngest, openCodeDataRoots } from './OpenCodeIngest.js';
import { UsageDatabase } from './UsageDatabase.js';
import { UsageIngest, type UsageSourceRoot } from './UsageIngest.js';
import { isUsageParserName } from './UsageValidation.js';
import {
  serializeUsageWorkerError,
  type UsageWorkerData,
  type UsageWorkerEnvelope,
  type UsageWorkerResponse,
} from './UsageWorkerProtocol.js';

const RETRY_DELAY_MS = 60_000;
const IDLE_RECONCILE_DELAY_MS = 5 * 60_000;
const data = validWorkerData(workerData);
if (!parentPort || !data) throw new Error('Usage worker requires a parent port and database path.');
const openCodeRoots = data.openCodeRoots ?? openCodeDataRoots();

const droidRoots = data.droidSettingsRoots ?? droidSettingsRoots();
const database = new UsageDatabase({
  databasePath: data.databasePath,
  modelAliases: loadDroidModelAliases(droidRoots),
  ...(data.timeZone ? { timeZone: data.timeZone } : {}),
});
const sourceState: RemoteUsageSync['sources'] = {
  jsonl: 'indexing',
  openCode: 'indexing',
  droid: 'indexing',
};
let closed = false;
let jsonlReady = false;
let jsonlBackground: Promise<void> | null = null;
let jsonlRetryTimer: NodeJS.Timeout | null = null;
const openCodeWatchers = new Map<string, FSWatcher>();

const ingest = new UsageIngest({
  database,
  ...(data.roots ? { roots: data.roots } : {}),
  onError: () => {
    sourceFailed('jsonl');
    scheduleJsonlRetry();
  },
  onReconciled: () => {
    if (jsonlReady && !closed) sourceState.jsonl = 'ready';
  },
});
const openCode = new OpenCodeIngest({
  store: database,
  ...(data.openCodeRoots ? { roots: data.openCodeRoots } : {}),
});
const droid = new DroidSettingsIngest({
  store: database,
  roots: droidRoots,
  onDirty: () => {
    droidDrain.wake(0);
  },
});
const openCodeDrain = sourceDrain('openCode', async () => {
  ensureOpenCodeWatchers();
  const { backlog, unavailableSources } = await openCode.reconcile();
  return { backlog, retrySoon: unavailableSources > 0 };
});
const droidDrain = sourceDrain('droid', () => droid.reconcile());
let tail = Promise.resolve();

startJsonl();
openCodeDrain.start();
droidDrain.start();

parentPort.on('message', (envelope: UsageWorkerEnvelope) => {
  tail = tail.then(
    () => handle(envelope),
    () => handle(envelope),
  );
  void tail.catch(() => {
    console.error('Usage worker operation failed.');
  });
});

async function handle(envelope: UsageWorkerEnvelope): Promise<void> {
  const { request, replyPort } = envelope;
  try {
    if (closed && request.type !== 'close') throw new Error('Usage worker is closed.');
    if (request.type === 'close') {
      await close();
      reply(replyPort, { ok: true, value: { closed: true } });
      return;
    }
    if (request.type === 'record-droidex-sessions') {
      reply(replyPort, { ok: true, value: database.recordDroidexSessions(request.ids) });
      return;
    }
    reply(replyPort, {
      ok: true,
      value: { ...database.snapshot(), sync: syncStatus() },
    });
  } catch (error) {
    reply(replyPort, serializeUsageWorkerError(error));
  }
}

function startJsonl(): void {
  if (closed || jsonlBackground) return;
  clearJsonlTimer();
  if (!jsonlReady) sourceState.jsonl = 'indexing';
  const operation = ingest
    .start()
    .then(() => {
      if (closed) return;
      jsonlReady = true;
      sourceState.jsonl = 'ready';
    })
    .catch(() => {
      sourceFailed('jsonl');
      scheduleJsonlRetry();
    })
    .finally(() => {
      if (jsonlBackground === operation) jsonlBackground = null;
    });
  jsonlBackground = operation;
}

function scheduleJsonlRetry(): void {
  if (closed || jsonlRetryTimer) return;
  jsonlRetryTimer = setTimeout(() => {
    jsonlRetryTimer = null;
    if (jsonlReady) retryJsonl();
    else startJsonl();
  }, RETRY_DELAY_MS);
  jsonlRetryTimer.unref();
}

function retryJsonl(): void {
  void ingest.reconcile().catch(() => {
    sourceFailed('jsonl');
    scheduleJsonlRetry();
  });
}

/** Reconciles one source until its backlog is gone, then again when it changes or time passes. */
function sourceDrain(
  source: 'openCode' | 'droid',
  reconcile: () => Promise<{ backlog: boolean; retrySoon?: boolean }>,
) {
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let wakeScheduled = false;
  let wakes = 0;

  function start(): void {
    if (closed || running) return;
    clearTimeout(timer);
    wakeScheduled = false;
    running = drain().finally(() => {
      running = null;
    });
  }

  async function drain(): Promise<void> {
    try {
      let more: boolean;
      let retrySoon: boolean | undefined;
      do {
        const wakesAtStart = wakes;
        const passStartedAt = performance.now();
        const pass = await reconcile();
        retrySoon = pass.retrySoon;
        more = pass.backlog || wakes !== wakesAtStart;
        if (more && !closed) {
          sourceState[source] = 'indexing';
          await rest(restAfterPass(passStartedAt));
        }
      } while (more && !closed);
      if (closed) return;
      sourceState[source] = 'ready';
      schedule(retrySoon ? RETRY_DELAY_MS : IDLE_RECONCILE_DELAY_MS);
    } catch {
      sourceFailed(source);
      schedule(RETRY_DELAY_MS);
    }
  }

  function schedule(delayMs: number): void {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(start, delayMs);
    timer.unref();
  }

  return {
    start,
    wake(delayMs: number): void {
      wakes += 1;
      if (running || wakeScheduled) return;
      wakeScheduled = true;
      schedule(delayMs);
    },
    async close(): Promise<void> {
      clearTimeout(timer);
      await running;
    },
  };
}

function ensureOpenCodeWatchers(): void {
  for (const root of openCodeRoots) {
    if (openCodeWatchers.has(root)) continue;
    try {
      const watcher = watch(root, (_event, filename) => {
        if (filename && !/\.db(?:-wal|-shm)?$/.test(filename)) return;
        openCodeDrain.wake(250);
      });
      watcher.unref();
      watcher.on('error', () => {
        watcher.close();
        openCodeWatchers.delete(root);
      });
      openCodeWatchers.set(root, watcher);
    } catch {
      // Scheduled discovery also retries roots that do not exist at startup.
    }
  }
}

function sourceFailed(source: keyof RemoteUsageSync['sources']): void {
  if (closed) return;
  sourceState[source] = 'error';
  console.error(`Usage ${source} reconciliation failed.`);
}

function syncStatus(): RemoteUsageSync {
  const sources = { ...sourceState };
  return {
    status: overallStatus(Object.values(sources)),
    sources,
  };
}

function overallStatus(states: readonly UsageSyncState[]): UsageSyncState {
  if (states.includes('error')) return 'error';
  return states.includes('indexing') ? 'indexing' : 'ready';
}

async function close(): Promise<void> {
  if (closed) return;
  closed = true;
  clearJsonlTimer();
  for (const watcher of openCodeWatchers.values()) watcher.close();
  openCodeWatchers.clear();
  await Promise.allSettled([
    ingest.close(),
    jsonlBackground,
    openCodeDrain.close(),
    droidDrain.close(),
  ]);
  droid.close();
  database.close();
}

function clearJsonlTimer(): void {
  if (!jsonlRetryTimer) return;
  clearTimeout(jsonlRetryTimer);
  jsonlRetryTimer = null;
}

function reply(port: UsageWorkerEnvelope['replyPort'], response: UsageWorkerResponse): void {
  try {
    port.postMessage(response);
  } finally {
    port.close();
  }
}

function loadDroidModelAliases(roots: readonly string[]): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>();
  for (const root of roots) {
    let settings: unknown;
    try {
      settings = JSON.parse(readFileSync(join(dirname(resolve(root)), 'settings.json'), 'utf8'));
    } catch {
      continue;
    }
    if (!isRecord(settings) || !Array.isArray(settings.customModels)) continue;
    for (const model of settings.customModels) {
      if (
        isRecord(model) &&
        typeof model.id === 'string' &&
        model.id.length > 0 &&
        typeof model.model === 'string' &&
        model.model.length > 0 &&
        !aliases.has(model.id)
      ) {
        aliases.set(model.id, model.model);
      }
    }
  }
  return aliases;
}

function validWorkerData(value: unknown): UsageWorkerData | null {
  if (
    !isRecord(value) ||
    typeof value.databasePath !== 'string' ||
    value.databasePath.length === 0
  ) {
    return null;
  }
  const result: UsageWorkerData = { databasePath: value.databasePath };
  if (value.timeZone !== undefined) {
    if (typeof value.timeZone !== 'string') return null;
    result.timeZone = value.timeZone;
  }
  if (value.roots !== undefined) {
    const roots = validRoots(value.roots);
    if (!roots) return null;
    result.roots = roots;
  }
  if (value.openCodeRoots !== undefined) {
    const roots = validPaths(value.openCodeRoots);
    if (!roots) return null;
    result.openCodeRoots = roots;
  }
  if (value.droidSettingsRoots !== undefined) {
    const roots = validPaths(value.droidSettingsRoots);
    if (!roots) return null;
    result.droidSettingsRoots = roots;
  }
  return result;
}

function validPaths(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 32) return null;
  return value.every((path) => typeof path === 'string' && path.length > 0 && path.length <= 4_096)
    ? value
    : null;
}

function validRoots(value: unknown): UsageSourceRoot[] | null {
  if (!Array.isArray(value) || value.length > 32) return null;
  const roots: UsageSourceRoot[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.path !== 'string' || entry.path.length === 0) return null;
    const { parserName, path } = entry;
    if (typeof parserName !== 'string') return null;
    if (parserName !== 'grok' && !isUsageParserName(parserName)) return null;
    roots.push({ parserName, path });
  }
  return roots;
}
