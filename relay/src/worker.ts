import { HANDLE_PATTERN } from '../../packages/remote/src/index';
import type { Environment } from './runtime';
export { RelayRoom } from './room';

const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

function resolveRequestId(request: Request): string {
  const incoming = request.headers.get('X-Request-ID');
  return incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : crypto.randomUUID();
}

export default {
  async fetch(request: Request, env: Environment): Promise<Response> {
    const requestId = resolveRequestId(request);
    const baseHeaders = { ...headers, 'X-Request-ID': requestId };
    const origin = request.headers.get('Origin');
    const cors = {
      ...baseHeaders,
      'Access-Control-Allow-Origin': env.WEB_ORIGIN,
      'Access-Control-Expose-Headers': 'X-Request-ID',
      Vary: 'Origin',
    };
    const pathname = new URL(request.url).pathname;
    if (pathname === '/health' && request.method === 'GET') {
      return new Response(JSON.stringify({ ok: true, service: 'droidex-relay' }), {
        status: 200,
        headers: baseHeaders,
      });
    }
    if (origin && origin !== env.WEB_ORIGIN)
      return new Response('{"status":"locked"}', { status: 403, headers: baseHeaders });
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Request-ID',
        },
      });
    }
    const path =
      /^\/v1\/handles\/([^/]+)\/(socket|challenge|claim|profile-challenge|profile)$/.exec(pathname);
    if (!path || !HANDLE_PATTERN.test(path[1]))
      return new Response('{"status":"locked"}', { status: 404, headers: cors });
    const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
    const limiter =
      path[2] === 'profile' && request.method === 'GET'
        ? env.PROFILE_READ_LIMIT
        : env.CONNECTION_LIMIT;
    if (!(await limiter.limit({ key: ip })).success) {
      return new Response('{"status":"locked"}', {
        status: 429,
        headers: { ...cors, 'Retry-After': '60' },
      });
    }
    const room = env.ROOMS.get(env.ROOMS.idFromName(path[1]));
    const forwardedHeaders = new Headers(request.headers);
    forwardedHeaders.set('X-Request-ID', requestId);
    const response = await room.fetch(new Request(request, { headers: forwardedHeaders }));
    if (response.status === 101) return response;
    const outgoing = new Response(response.body, response);
    for (const [name, value] of Object.entries(cors)) outgoing.headers.set(name, value);
    return outgoing;
  },
};
