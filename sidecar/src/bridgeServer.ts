// The sidecar's single outbound surface: authenticated WebSocket fan-out,
// ordered event batching/replay, and token-gated HTTP routes. The packaged
// entry and perf harness both use this exact transport path.

import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { createServer } from 'node:http';

import { assertValidBridgeCommand } from './bridgeCommandValidation.js';
import { CanvasCommandError } from './canvas/canvasError.js';
import { BridgeEventBatcher, type BridgeEventBatchMetadata } from './bridgeEventBatcher.js';
import { BridgeReplayBuffer, type SerializedEventBatch } from './bridgeReplayBuffer.js';
import {
  BRIDGE_PROTOCOL_VERSION,
  type BridgeResetMessage,
  type BridgeRuntimeSnapshot,
  type BridgeSnapshotMessage,
  type ClientCommand,
  type ServerEvent,
  type ServerEventBatch,
  type ServerWireMessage,
} from '@droidex/protocol';
import { emptyRuntimeSnapshot } from './runtimeSnapshot.js';
import { hotPathMetrics } from './telemetry/hotPathMetrics.js';
import { VoiceConnectionOwners } from './voiceConnectionOwners.js';
import type { CanvasImages } from './canvas/canvasImageRoute.js';
import type { ProjectExportAdmission } from './canvas/projectExports.js';
import { serveLazyCanvasRoutes } from './canvas/lazyCanvasHttpRoutes.js';
import { serveBridgeDiagnostics } from './bridgeDiagnosticRoutes.js';
import type { RemindersAhead } from './bot/reminders.js';
import { sameBridgeToken } from './bridgeToken.js';
import { serveProfileUsage } from './usage/profileRoute.js';
import type { LibraryService } from './library/LibraryService.js';
import { serveLibraryObjects } from './library/libraryObjectRoute.js';

const HOST = '127.0.0.1';
const SOFT_CLIENT_BUFFER_BYTES = 512 * 1024;
const HARD_CLIENT_BUFFER_BYTES = 8 * 1024 * 1024;
const CLIENT_CLOSE_DRAIN_MS = 250;
// Commands a client may send before it is caught up and let in, by count and
// by size. A renderer flushes at most `MAX_QUEUED_COMMANDS` (256, in
// `src/lib/bridge.ts`) the moment its socket opens, so the count is that cap
// plus room for the commands a reconnect sends live, such as re-watching each
// open canvas. Keep the two coupled: no well-behaved renderer may reach it.
const MAX_EARLY_COMMANDS = 320;
const MAX_EARLY_BYTES = 8 * 1024 * 1024;

export interface BridgeServer {
  readonly port: number;
  readonly ready: Promise<void>;
  broadcast(event: ServerEvent): void;
  /**
   * Notified when a renderer page's socket goes away, so an owner holding
   * per-page state can release it. A client that connected without a page ID
   * is never reported, because nothing could have been held for it.
   */
  onPageGone(listener: (pageId: string) => void): () => void;
  /** Whether a window is connected, so the sidebar's questions can be answered. */
  windowOpen(): boolean;
  close(): Promise<void>;
}

export function startBridgeServer(options: {
  requestedPort: number;
  token: string;
  canvasImages?: CanvasImages;
  canvasExportToken?: string;
  /** Admits an export into the chat's project folder, until the chat closes. */
  admitProjectExport?: (appSessionId: string) => ProjectExportAdmission | null;
  // `pageId` identifies the renderer page the command came from, when it sent
  // one, so an owner can scope per-page state to it. `reply` sends a direct
  // wire message only to the requesting socket without broadcasting.
  onCommand: (
    command: ClientCommand,
    pageId: string | null,
    reply?: (message: ServerWireMessage) => void,
  ) => Promise<void>;
  onWindowConnected?: () => void;
  /** What windows may see of an event, or undefined to keep it from them and their replay. */
  visibleEvent?: (event: ServerEvent) => ServerEvent | undefined;
  getSnapshot?: (
    reason: BridgeSnapshotMessage['reason'],
  ) => Promise<BridgeRuntimeSnapshot> | BridgeRuntimeSnapshot;
  // Electron reads it from /health to warn before a quit stops working agents.
  workingSessionCount?: () => number;
  // Approvals, questions, or secret cards waiting on a human answer.
  waitingSessionCount?: () => number;
  // Electron keeps a windowless sidecar running for these too.
  reportWakesDue?: () => number;
  // And warns that these do not reach the user while the app is closed.
  reminders?: () => RemindersAhead | undefined;
  getProfileUsage?: () => unknown;
  library?: LibraryService;
  onChildHistoryWatch?: (
    owner: object,
    command: Extract<ClientCommand, { type: 'child.watchHistory' }>,
  ) => void;
  onChildHistoryDisconnect?: (owner: object) => void;
}): BridgeServer {
  const clients = new Set<WebSocket>();
  const pageGoneListeners = new Set<(pageId: string) => void>();
  const voiceOwners = new VoiceConnectionOwners((appSessionId) => {
    void options
      .onCommand({ type: 'voice.stop', appSessionId }, null)
      .then(() => {
        broadcast({ type: 'voice.state', appSessionId, status: 'closed' });
      })
      .catch((error: unknown) => {
        console.error('Orphaned voice session could not be stopped:', error);
      });
  });
  const replay = new BridgeReplayBuffer();
  const admitProjectExport = options.admitProjectExport ?? (() => null);
  let boundPort = options.requestedPort;
  let closed = false;
  let closePromise: Promise<void> | null = null;

  const server = createServer((req, res) => {
    if (
      serveLazyCanvasRoutes(req, res, {
        canvasImages: options.canvasImages,
        canvasExportToken: options.canvasExportToken,
        admitProjectExport,
      })
    )
      return;
    if (serveProfileUsage(req, res, options.token, options.getProfileUsage)) return;
    if (serveLibraryObjects(req, res, options.token, options.library)) return;
    if (
      serveBridgeDiagnostics(req, res, {
        token: options.token,
        port: boundPort,
        transport: () => {
          const queue = batcher.snapshot();
          return { generation: queue.generation, lastSeq: queue.lastSeq };
        },
        workingSessionCount: () => options.workingSessionCount?.() ?? 0,
        waitingSessionCount: () => options.waitingSessionCount?.() ?? 0,
        reportWakesDue: () => options.reportWakesDue?.() ?? 0,
        reminders: () => options.reminders?.(),
      })
    )
      return;
    res.writeHead(404).end('not found');
  });

  const wss = new WebSocketServer({ server });
  const batcher = new BridgeEventBatcher({
    isUnderPressure: () => maxBufferedAmount(clients) >= SOFT_CLIENT_BUFFER_BYTES,
    sendBatch,
    onQueueChanged: (snapshot) => {
      hotPathMetrics.recordTransportQueue({
        pendingEvents: snapshot.pendingLogicalEvents,
        pendingEstimatedBytes: snapshot.pendingEstimatedBytes,
        oldestPendingAgeMs: snapshot.oldestPendingAgeMs,
      });
    },
  });

  function broadcast(event: ServerEvent): void {
    if (closed) return;
    const visible = options.visibleEvent ? options.visibleEvent(event) : event;
    if (visible) batcher.enqueue(visible);
  }

  function sendBatch(
    batch: ServerEventBatch,
    metadata: BridgeEventBatchMetadata,
    batchData: string,
  ): void {
    const startedAt = performance.now();
    const replayEntry = replay.push(batch, batchData);
    if (replayEntry.bytes >= HARD_CLIENT_BUFFER_BYTES) replay.markHistoryUnavailable();
    let bytesSent = 0;
    let sendOperations = 0;
    let maxBufferedBytes = 0;

    for (const ws of clients) {
      if (ws.readyState !== ws.OPEN) continue;
      maxBufferedBytes = Math.max(maxBufferedBytes, ws.bufferedAmount);
      if (disconnectIfBackpressured(ws, replayEntry.bytes)) continue;
      ws.send(batchData);
      bytesSent += replayEntry.bytes;
      sendOperations += 1;
    }

    hotPathMetrics.recordTransport(performance.now() - startedAt, bytesSent, sendOperations);
    hotPathMetrics.recordTransportBatch({
      logicalEvents: metadata.logicalEvents,
      deliveredEvents: metadata.deliveredEvents,
      bytes: replayEntry.bytes,
      queueDelayMs: metadata.queueDelayMs,
      immediate: metadata.immediate,
    });
    hotPathMetrics.recordClientBufferedAmount(maxBufferedBytes);
    const replayState = replay.snapshot();
    hotPathMetrics.recordReplayBuffer(replayState.batches, replayState.bytes);
  }

  const ready = new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.requestedPort, HOST, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Sidecar bridge did not expose a TCP address.'));
        return;
      }
      boundPort = address.port;
      resolve();
    });
  });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '', `http://${HOST}`);
    if (!sameBridgeToken(url.searchParams.get('token'), options.token)) {
      ws.close(1008, 'unauthorized');
      return;
    }

    if (url.searchParams.get('bridgeProtocol') !== String(BRIDGE_PROTOCOL_VERSION)) {
      ws.close(1002, 'unsupported bridge protocol');
      return;
    }
    void admitClient(ws, url);
  });

  async function admitClient(ws: WebSocket, url: URL): Promise<void> {
    const pageId = url.searchParams.get('pageId');
    // Commands sent while the client is caught up (the app sends its first ones
    // the moment the socket opens) wait here and run in order once it is in.
    let early: RawData[] | null = [];
    const disconnect = () => {
      early = null;
      clients.delete(ws);
      voiceOwners.disconnected(ws);
      if (pageId) reportPageGone(pageId);
      options.onChildHistoryDisconnect?.(ws);
    };
    ws.on('close', disconnect);
    ws.on('error', disconnect);
    if (pageId) voiceOwners.connected(pageId, ws);
    let inside = false;
    let earlyBytes = 0;
    // Validation is the slow part of dispatch. Chain it per socket so a
    // canvas-bearing command cannot slip behind the interrupt sent after it;
    // command completion stays concurrent because a turn may run for minutes.
    let commandTail: Promise<void> = Promise.resolve();
    const enqueueMessage = (raw: RawData) => {
      commandTail = commandTail.then(() => handleMessage(ws, raw, pageId));
    };
    ws.on('message', (raw) => {
      if (inside) {
        enqueueMessage(raw);
        return;
      }
      if (!early) return;
      // A client that keeps sending while it is not yet in is cut off; it
      // reconnects and sends its first commands again.
      earlyBytes += rawSize(raw);
      if (early.length >= MAX_EARLY_COMMANDS || earlyBytes > MAX_EARLY_BYTES) {
        early = null;
        ws.close(1008, 'too many commands before ready');
      } else early.push(raw);
    });
    const admitted = await resumeClient(ws, url, pageId);
    if (!admitted || ws.readyState !== ws.OPEN) {
      early = null;
      return;
    }
    clients.add(ws);
    options.onWindowConnected?.();
    const waiting = early;
    early = null;
    inside = true;
    for (const raw of waiting) enqueueMessage(raw);
  }

  async function resumeClient(ws: WebSocket, url: URL, pageId: string | null): Promise<boolean> {
    const resumeGeneration = url.searchParams.get('resumeGeneration');
    const resumeSeqValue = url.searchParams.get('resumeSeq');
    const fresh = resumeGeneration === null && resumeSeqValue === null;
    // Only a page draws the cards a snapshot restores.
    if (fresh && pageId === null) return true;

    // A reset/replay cursor must never acknowledge logical events that are
    // still sitting in the timer window. Flush before taking the cursor so
    // every acknowledged sequence is either replayable or explicitly outside
    // the retained window.
    batcher.flush();
    const current = batcher.snapshot();
    if (fresh) return sendSnapshotThenCatchUp(ws, current.lastSeq, 'no_cursor');
    const resumeSeq = nonNegativeInteger(resumeSeqValue);
    if (resumeGeneration === null || resumeSeq === null) {
      sendReset(ws, current.lastSeq, 'invalid_resume');
      return true;
    }

    if (resumeGeneration !== batcher.generation) {
      return sendSnapshotThenCatchUp(ws, current.lastSeq, 'generation_changed');
    }
    if (resumeSeq > current.lastSeq) {
      sendReset(ws, current.lastSeq, 'invalid_resume');
      return true;
    }

    const missed = replay.replayAfter(resumeSeq);
    if (missed === null) {
      return sendSnapshotThenCatchUp(ws, current.lastSeq, 'replay_unavailable');
    }
    return replayBatches(ws, missed);
  }

  async function sendSnapshotThenCatchUp(
    ws: WebSocket,
    cursor: number,
    reason: BridgeSnapshotMessage['reason'],
  ): Promise<boolean> {
    await sendSnapshot(ws, cursor, reason);
    if (ws.readyState !== ws.OPEN) return false;
    batcher.flush();
    const missed = replay.replayAfter(cursor);
    if (missed === null || missed.length === 0) return true;
    return replayBatches(ws, missed);
  }

  function replayBatches(ws: WebSocket, missed: readonly SerializedEventBatch[]): boolean {
    const startedAt = performance.now();
    let replayedBytes = 0;
    let replayedEvents = 0;
    let sendOperations = 0;
    for (const entry of missed) {
      if (disconnectIfBackpressured(ws, entry.bytes)) return false;
      ws.send(entry.data);
      replayedBytes += entry.bytes;
      replayedEvents += entry.eventCount;
      sendOperations += 1;
    }
    if (missed.length > 0) {
      hotPathMetrics.recordTransport(performance.now() - startedAt, replayedBytes, sendOperations);
      hotPathMetrics.recordReplay(missed.length, replayedEvents, replayedBytes);
    }
    return true;
  }

  function sendReset(ws: WebSocket, lastSeq: number, reason: BridgeResetMessage['reason']): void {
    sendDirectWire(ws, {
      type: 'bridge.reset',
      generation: batcher.generation,
      lastSeq,
      reason,
    });
  }

  async function sendSnapshot(
    ws: WebSocket,
    lastSeq: number,
    reason: BridgeSnapshotMessage['reason'],
  ): Promise<void> {
    let snapshot: BridgeRuntimeSnapshot;
    try {
      snapshot = (await options.getSnapshot?.(reason)) ?? emptyRuntimeSnapshot();
    } catch (error) {
      console.error('Bridge snapshot failed:', error);
      snapshot = emptyRuntimeSnapshot();
    }
    sendDirectWire(ws, {
      type: 'bridge.snapshot',
      generation: batcher.generation,
      lastSeq,
      reason,
      snapshot,
    });
  }

  async function handleMessage(ws: WebSocket, raw: RawData, pageId: string | null): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(messageText(raw));
    } catch {
      sendDirectWire(ws, { type: 'error', message: 'Invalid JSON command' });
      return;
    }
    // Echoed, so a waiter rejects only for its own command and not for
    // another one failing from the same window.
    const requestId =
      typeof parsed === 'object' &&
      parsed !== null &&
      'requestId' in parsed &&
      typeof parsed.requestId === 'string'
        ? parsed.requestId
        : undefined;
    const reportFailure = (error: unknown) => {
      sendDirectWire(ws, {
        type: 'error',
        ...commandFailure(error),
        ...(requestId !== undefined ? { requestId } : {}),
      });
    };
    try {
      await assertValidBridgeCommand(parsed);
      const command = parsed as ClientCommand;
      if (command.type === 'child.watchHistory') {
        if (!options.onChildHistoryWatch)
          throw new Error('Child history observation is unavailable.');
        options.onChildHistoryWatch(ws, command);
      } else if (command.type === 'voice.start' || command.type === 'voice.stop')
        void runVoiceCommand(command, pageId).catch(reportFailure);
      else {
        const reply = (message: ServerWireMessage) => {
          // What happened before the answer arrives before it.
          batcher.flush();
          sendDirectWire(ws, message);
        };
        void options.onCommand(command, pageId, reply).catch(reportFailure);
      }
    } catch (error) {
      reportFailure(error);
    }
  }

  // The page that started a call owns it: only a start that succeeds moves
  // ownership, and only the owning page can stop it.
  async function runVoiceCommand(
    command: Extract<ClientCommand, { type: 'voice.start' | 'voice.stop' }>,
    pageId: string | null,
  ): Promise<void> {
    if (command.type === 'voice.stop') {
      if (voiceOwners.stopped(command.appSessionId, pageId ?? ''))
        await options.onCommand(command, pageId);
      return;
    }
    if (!pageId) throw new Error('Voice requires a renderer page ID. Reload DROIDEX.');
    const { appSessionId, attempt } = command;
    voiceOwners.startBegan(appSessionId, pageId, attempt);
    // A failed start has already been reported to its chat by the voice owner;
    // here it only means this page does not take the call.
    const started = await options.onCommand(command, pageId).then(
      () => true,
      () => false,
    );
    if (started) voiceOwners.startSucceeded(appSessionId, attempt);
    else voiceOwners.startFailed(appSessionId, attempt);
  }

  function sendDirectWire(ws: WebSocket, message: ServerWireMessage): void {
    if (ws.readyState !== ws.OPEN) return;
    const startedAt = performance.now();
    const data = JSON.stringify(message);
    const payloadBytes = Buffer.byteLength(data);
    if (disconnectIfBackpressured(ws, payloadBytes)) return;
    ws.send(data);
    hotPathMetrics.recordTransport(performance.now() - startedAt, payloadBytes, 1);
  }

  function disconnectIfBackpressured(ws: WebSocket, payloadBytes: number): boolean {
    const projectedBufferedBytes = ws.bufferedAmount + payloadBytes;
    hotPathMetrics.recordClientBufferedAmount(projectedBufferedBytes);
    if (projectedBufferedBytes < HARD_CLIENT_BUFFER_BYTES) return false;
    clients.delete(ws);
    hotPathMetrics.recordBackpressureDisconnect(projectedBufferedBytes);
    ws.terminate();
    return true;
  }

  function messageText(raw: RawData): string {
    if (Buffer.isBuffer(raw)) return raw.toString('utf8');
    if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8');
    return Buffer.concat(raw).toString('utf8');
  }

  function close(): Promise<void> {
    if (closePromise) return closePromise;
    closed = true;
    batcher.close();
    voiceOwners.close();
    closePromise = new Promise<void>((resolve) => {
      let pendingServers = 2;
      const settled = () => {
        pendingServers -= 1;
        if (pendingServers === 0) resolve();
      };
      const forceClose = setTimeout(() => {
        for (const ws of clients.keys()) ws.terminate();
        clients.clear();
      }, CLIENT_CLOSE_DRAIN_MS);
      forceClose.unref();

      for (const ws of clients.keys()) {
        if (ws.readyState === ws.OPEN) ws.close(1001, 'sidecar shutting down');
        else ws.terminate();
      }
      wss.close(() => {
        clearTimeout(forceClose);
        settled();
      });
      server.close(settled);
    });
    return closePromise;
  }

  function onPageGone(listener: (pageId: string) => void): () => void {
    pageGoneListeners.add(listener);
    return () => pageGoneListeners.delete(listener);
  }

  /** One listener's failure must not keep the others from cleaning up. */
  function reportPageGone(pageId: string): void {
    for (const listener of pageGoneListeners) {
      try {
        listener(pageId);
      } catch (error) {
        console.error('A bridge page-gone listener failed:', error);
      }
    }
  }

  return {
    get port() {
      return boundPort;
    },
    ready,
    broadcast,
    onPageGone,
    windowOpen: () => clients.size > 0,
    close,
  };
}

/** A Canvas rejection keeps its stable code (spec §8); anything else is plain. */
function commandFailure(error: unknown): { code?: string; message: string } {
  if (error instanceof CanvasCommandError)
    return { code: `canvas.${error.code}`, message: error.message };
  return { message: error instanceof Error ? error.message : String(error) };
}

function maxBufferedAmount(clients: Iterable<WebSocket>): number {
  let max = 0;
  for (const ws of clients) max = Math.max(max, ws.bufferedAmount);
  return max;
}

function nonNegativeInteger(value: string | null): number | null {
  if (value === null || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function rawSize(raw: RawData): number {
  if (Array.isArray(raw)) return raw.reduce((total, chunk) => total + chunk.length, 0);
  return raw instanceof ArrayBuffer ? raw.byteLength : raw.length;
}
