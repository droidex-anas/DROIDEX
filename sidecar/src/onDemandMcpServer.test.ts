import assert from 'node:assert/strict';
import test from 'node:test';
import { createSdkMcpServer, tool } from '@factory/droid-sdk/node';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { OnDemandMcpServer } from './onDemandMcpServer.js';

test('a client has the real tools by the time load_tools answers', async () => {
  const server = new OnDemandMcpServer(
    createSdkMcpServer({
      name: 'droidex-browser',
      tools: [tool('browser_open', 'Open a page', { url: z.string() }, ({ url }) => `At ${url}`)],
    }),
  );
  const { url, headers } = await server.start();
  let known: string[] = [];
  const client = new Client(
    { name: 'test', version: '1' },
    {
      listChanged: {
        tools: {
          debounceMs: 0,
          onChanged: (_error, tools) => {
            known = (tools ?? []).map(({ name }) => name);
          },
        },
      },
    },
  );
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: {
          headers: Object.fromEntries((headers ?? []).map(({ name, value }) => [name, value])),
        },
      }),
    );
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map(({ name }) => name),
      ['load_tools'],
    );
    await client.callTool({ name: 'load_tools', arguments: {} });
    assert.deepEqual(known, ['browser_open']);
    const refused = await client.callTool({ name: 'browser_open', arguments: {} });
    assert.equal(refused.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});
