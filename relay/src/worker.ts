import { HANDLE_PATTERN } from '../../packages/remote/src/index';
import type { Environment } from './runtime';
export { RelayRoom } from './room';

const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };

export default {
  async fetch(request: Request, env: Environment): Promise<Response> {
    const origin = request.headers.get('Origin');
    const allowed = env.WEB_ORIGIN.split(',').map((origin) => origin.trim());
    const cors = {
      ...headers,
      'Access-Control-Allow-Origin': origin ?? allowed[0],
      Vary: 'Origin',
    };
    if (origin && !allowed.includes(origin))
      return new Response('{"status":"locked"}', { status: 403, headers });
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        },
      });
    }
    const path =
      /^\/v1\/handles\/([^/]+)\/(socket|challenge|claim|profile-challenge|profile)$/.exec(
        new URL(request.url).pathname,
      );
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
    const response = await room.fetch(request);
    if (response.status === 101) return response;
    const outgoing = new Response(response.body, response);
    for (const [name, value] of Object.entries(cors)) outgoing.headers.set(name, value);
    return outgoing;
  },
};
