// Runs one local LinkNode process (mac, linux, or vm) with its own data folder and HTTP control port.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { PcKind } from '../packages/protocol/src/link.ts';
import { LinkNode } from '../sidecar/src/link/pcLink.ts';

const [dir, relayUrl, name, kindArg] = process.argv.slice(2);
if (!dir || !relayUrl || !name || (kindArg !== 'computer' && kindArg !== 'worker')) {
  console.error('Usage: link-node.ts <dir> <relayUrl> <name> <computer|worker>');
  process.exit(1);
}
const kind: PcKind = kindArg;
mkdirSync(dir, { recursive: true });
const stateFile = join(dir, 'state.json');
const controlFile = join(dir, 'control.json');

const node = await LinkNode.create({
  relayUrl,
  name,
  kind,
  load: async () => {
    try {
      return readFileSync(stateFile, 'utf8');
    } catch {
      return null;
    }
  },
  save: async (data: string) => {
    writeFileSync(stateFile, data, { mode: 0o600 });
  },
});

await node.start();

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  try {
    const path = req.url ?? '/';
    const body = req.method === 'POST' ? await readJson(req) : {};

    if (req.method === 'GET' && path === '/pcs') {
      const peers = node.pcList.listPeers().map((pc) => ({
        ...pc,
        mayControl: node.pcList.mayControl(pc.id),
        remoteMayControl: node.pcList.remoteMayControl(pc.id),
      }));
      sendJson(res, 200, {
        me: node.me,
        peers,
        pendingAllows: node.listPendingAllows(),
      });
      return;
    }

    if (req.method === 'POST' && path === '/invite') {
      const inviteKind = body.kind;
      if (inviteKind !== 'computer' && inviteKind !== 'worker') {
        sendJson(res, 400, { error: 'Specify "worker" or "computer".' });
        return;
      }
      sendJson(res, 200, node.invite(inviteKind));
      return;
    }

    if (req.method === 'POST' && path === '/join') {
      sendJson(res, 200, await node.join(String(body.link ?? '')));
      return;
    }

    if (req.method === 'POST' && path === '/allow') {
      sendJson(res, 200, { pc: await node.allow(String(body.name ?? '')) });
      return;
    }

    if (req.method === 'POST' && path === '/remove') {
      sendJson(res, 200, { pc: await node.remove(String(body.name ?? '')) });
      return;
    }

    if (req.method === 'POST' && path === '/control') {
      const pc = await node.setMayControl(String(body.name ?? ''), Boolean(body.enabled));
      sendJson(res, 200, { pc, enabled: Boolean(body.enabled) });
      return;
    }

    if (req.method === 'POST' && path === '/ping') {
      sendJson(res, 200, await node.ping(String(body.name ?? '')));
      return;
    }

    if (req.method === 'POST' && path === '/call') {
      const callId = typeof body.callId === 'string' ? body.callId : undefined;
      const value = await node.call(
        String(body.name ?? ''),
        String(body.method ?? ''),
        body.args,
        callId ? { callId } : undefined,
      );
      sendJson(res, 200, { value });
      return;
    }

    if (req.method === 'POST' && path === '/dial-raw') {
      const link = await node.dialRaw(
        { address: String(body.address ?? ''), id: String(body.id ?? '') },
        typeof body.joinSecret === 'string' ? body.joinSecret : undefined,
      );
      link.end('probe-done');
      sendJson(res, 200, { connected: true });
      return;
    }

    sendJson(res, 404, { error: `Unknown control path: ${path}` });
  } catch (error) {
    sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
  }
});

server.listen(0, '127.0.0.1', () => {
  const port = (server.address() as AddressInfo).port;
  writeFileSync(
    controlFile,
    JSON.stringify(
      { pid: process.pid, port, name: node.me.name, kind: node.me.kind, address: node.me.address, id: node.me.id },
      null,
      2,
    ),
  );
  console.log(`READY ${node.me.name} (${node.me.kind}) ${node.me.address} port=${port}`);
});

const shutdown = () => {
  node.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
