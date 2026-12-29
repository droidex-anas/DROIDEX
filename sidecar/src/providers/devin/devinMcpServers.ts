import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { childEnv } from '../../childEnv.js';
import {
  EVERY_TRANSPORT,
  addressOf,
  estimateTokens,
  homeRelative,
  sentAsLine,
  type HarnessMcp,
  type ListedMcpServer,
} from '../mcpListing.js';
import { resolveDevinPath } from './DevinProvider.js';

const exec = promisify(execFile);

// Devin reads these from the repository whatever its config folder says, and
// takes no other setting that would turn one of their servers off.
const PROJECT_FILE = /(^|\/)(\.mcp\.json|\.devin\/[^/]+)$/;

export const devinMcp: HarnessMcp = {
  list: listDevinMcpServers,
  sentAtStart: sentAsLine,
  sharedTransports: EVERY_TRANSPORT,
  note: 'Devin lists its servers without connecting to them.',
};

/** The servers Devin lists for this folder. It connects to none of them, so nothing starts. */
async function listDevinMcpServers(
  cwd: string | undefined,
  signal: AbortSignal,
): Promise<ListedMcpServer[] | undefined> {
  const executable = resolveDevinPath();
  if (!executable) return undefined;
  const { stdout } = await exec(executable, ['mcp', 'list'], {
    cwd,
    env: childEnv(),
    signal,
    timeout: 20_000,
  });
  return parseDevinMcpList(stdout);
}

/** Reads `devin mcp list`: a line with each server's name, then its details indented below. */
export function parseDevinMcpList(output: string): ListedMcpServer[] {
  const servers: ListedMcpServer[] = [];
  for (const line of output.split('\n')) {
    const heading = /^ {2}([•✗]) (.+?)(?: {2}\(disabled\))?$/u.exec(line.trimEnd());
    if (heading) {
      const [, mark, name] = heading;
      servers.push({
        name,
        status: mark === '✗' ? 'disabled' : 'unchecked',
        origin: 'Devin',
        // Devin tells the model a server's name and nothing else until it asks.
        startTokens: estimateTokens(`- ${name}\n`),
      });
      continue;
    }
    const server = servers.at(-1);
    const [, field, value] = /^ {4}(Source|URL|Command): (.+)$/.exec(line.trimEnd()) ?? [];
    if (!server || !field) continue;
    if (field === 'Command') server.serverType = 'stdio';
    if (field === 'URL') {
      server.serverType = 'http';
      server.url = addressOf(value);
    }
    if (field === 'Source') {
      server.origin = homeRelative(value);
      if (PROJECT_FILE.test(value)) {
        server.project = value;
        server.fixed =
          'Devin always loads the servers in this project’s files, and has no setting to leave one out of a chat.';
      }
    }
  }
  return servers;
}
