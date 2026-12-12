import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { SdkMcpServer } from '@factory/droid-sdk/node';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

import type { PullRequestPort } from './pullRequests.js';
import type { ProjectService } from './ProjectService.js';
import { leadTools, type LeadToolPort } from './leadTools.js';
import {
  PROJECT_MCP_SERVER_NAME,
  projectToolRefusal,
  type ProjectRole,
} from './projectMcpPolicy.js';

export function createProjectMcpServer(
  caller: ProjectRole,
  projects: ProjectService,
  port: LeadToolPort,
  pullRequests: PullRequestPort,
) {
  const tools =
    caller.role === 'lead' ? leadTools(caller.projectId, projects, port, pullRequests) : [];
  return new ProjectMcpServer(caller, tools);
}

// The SDK fixes the path at /mcp and formats validation errors before dispatch.
// Use the same definitions for Codex, but pass raw HTTP arguments to the handlers.
class ProjectMcpServer extends SdkMcpServer {
  private readonly path = `/mcp/${randomBytes(16).toString('hex')}`;
  private listener?: ReturnType<typeof createServer>;
  private endpoint: SdkMcpServer['config'] = null;

  constructor(
    private readonly caller: ProjectRole,
    tools: SdkMcpServer['tools'],
  ) {
    super({ name: PROJECT_MCP_SERVER_NAME, tools });
  }

  override get config() {
    return this.endpoint;
  }

  override async start() {
    if (this.endpoint) return this.endpoint;
    if (this.listener) throw new Error('Project MCP listener is already starting.');
    const listener = createServer((request, response) => {
      void this.serve(request, response);
    });
    this.listener = listener;
    listener.listen(0, '127.0.0.1');
    const closed = new AbortController();
    listener.once('close', () => {
      closed.abort();
    });
    await once(listener, 'listening', { signal: closed.signal });
    const address = listener.address();
    if (this.listener !== listener || !address || typeof address === 'string')
      throw new Error('Project MCP listener is unavailable.');
    this.endpoint = {
      type: 'http',
      name: this.name,
      url: `http://127.0.0.1:${String(address.port)}${this.path}`,
      headers: [],
    };
    return this.endpoint;
  }

  override async close() {
    const listener = this.listener;
    this.listener = undefined;
    this.endpoint = null;
    if (!listener) return;
    listener.close();
    listener.closeAllConnections();
    await once(listener, 'close');
  }

  private async serve(request: IncomingMessage, response: ServerResponse) {
    if (request.url !== this.path) return response.writeHead(404).end();
    if (request.method !== 'POST') return response.writeHead(405).end();
    const server = new McpServer(
      { name: this.name, version: this.version },
      { capabilities: { tools: {} } },
    );
    server.server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: this.tools.map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema: zodToJsonSchema(z.object(inputSchema ?? {}).strict(), {
          $refStrategy: 'none',
        }),
      })),
    }));
    server.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const entry = this.tools.find((tool) => tool.name === params.name);
      if (!entry)
        return {
          isError: true,
          content: [{ type: 'text', text: projectToolRefusal(this.caller, params.name) }],
        };
      const result = await entry.handler(params.arguments ?? {});
      return typeof result === 'string' ? { content: [{ type: 'text', text: result }] } : result;
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    response.once('close', () => void server.close());
    try {
      await server.connect(transport);
      await transport.handleRequest(request, response);
    } catch {
      if (!response.headersSent) response.writeHead(400);
      response.end();
    }
  }
}
