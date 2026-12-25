import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

function resolveRequestId(request: IncomingMessage): string {
  const raw = request.headers['x-request-id'];
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  return candidate && SAFE_REQUEST_ID.test(candidate) ? candidate : randomUUID();
}

import { sameBridgeToken } from './bridgeToken.js';
import { hotPathMetrics } from './telemetry/hotPathMetrics.js';

interface BridgeDiagnosticRouteOptions {
  token: string;
  port: number;
  transport: () => { generation: string; lastSeq: number };
  workingSessionCount: () => number;
  reportWakesDue: () => number;
}

/** Token-gated process diagnostics served beside the bridge websocket. */
export function serveBridgeDiagnostics(
  request: IncomingMessage,
  response: ServerResponse,
  options: BridgeDiagnosticRouteOptions,
): boolean {
  return serveHealth(request, response, options) || serveHotPathMetrics(request, response, options);
}

function serveHealth(
  request: IncomingMessage,
  response: ServerResponse,
  options: BridgeDiagnosticRouteOptions,
): boolean {
  const match = authenticatedGetUrl(request, response, options, '/health');
  if (match === 'miss') return false;
  if (match === 'answered') return true;
  const transport = options.transport();
  response.writeHead(200, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-request-id': resolveRequestId(request),
  });
  response.end(
    JSON.stringify({
      ok: true,
      generation: transport.generation,
      lastSeq: transport.lastSeq,
      eventLoopDelayMs: hotPathMetrics.eventLoopMeanMs(),
      workingSessions: options.workingSessionCount(),
      reportWakesDue: options.reportWakesDue(),
    }),
  );
  return true;
}

function serveHotPathMetrics(
  request: IncomingMessage,
  response: ServerResponse,
  options: BridgeDiagnosticRouteOptions,
): boolean {
  const match = authenticatedGetUrl(request, response, options, '/perf/metrics');
  if (match === 'miss') return false;
  if (match === 'answered') return true;
  const url = match;
  // Production idle never arms the 10 ms sampler. Support can opt in for
  // the rest of this process: GET /perf/metrics?token=…&eventLoop=1
  if (url.searchParams.get('eventLoop') === '1') hotPathMetrics.enableEventLoop();
  response.writeHead(200, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-request-id': resolveRequestId(request),
  });
  response.end(JSON.stringify(hotPathMetrics.snapshot()));
  return true;
}

function authenticatedGetUrl(
  request: IncomingMessage,
  response: ServerResponse,
  options: BridgeDiagnosticRouteOptions,
  path: string,
): URL | 'miss' | 'answered' {
  const url = new URL(request.url ?? '/', `http://127.0.0.1:${String(options.port)}`);
  if (url.pathname !== path) return 'miss';
  if (request.method !== 'GET') {
    response.writeHead(405).end('method not allowed');
    return 'answered';
  }
  if (!sameBridgeToken(url.searchParams.get('token'), options.token)) {
    response.writeHead(401).end('unauthorized');
    return 'answered';
  }
  return url;
}
