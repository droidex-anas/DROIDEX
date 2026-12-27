import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import type { ClientCommand, McpServerInfo, ServerEvent } from '@droidex/protocol';

const sentry: McpServerInfo = {
  name: 'sentry',
  status: 'connected',
  source: 'user',
  isManaged: false,
  serverType: 'http',
  toolCount: 0,
  hasAuthTokens: true,
  owner: 'shared',
  loads: [{ harness: 'droid', enabled: true }],
};

// A fake sidecar that can be restarted: the old socket closes and the bridge's
// reconnect reaches a new runtime generation, announced by a snapshot.
async function openMcpSettings(page: Page) {
  const mcpCommands: ClientCommand[] = [];
  let socket: WebSocketRoute | undefined;
  let generation = 'mcp-settings-original';
  let seq = 0;
  let isRestarting = false;
  let loseNextMcpCommand = false;

  const emit = (event: ServerEvent) => {
    seq += 1;
    socket?.send(
      JSON.stringify({
        type: 'events.batch',
        generation,
        firstSeq: seq,
        lastSeq: seq,
        events: [{ seq, event }],
      }),
    );
  };
  const announceReplacement = () => {
    isRestarting = false;
    generation = 'mcp-settings-replacement';
    seq = 0;
    socket?.send(
      JSON.stringify({
        type: 'bridge.snapshot',
        generation,
        lastSeq: 0,
        reason: 'generation_changed',
        snapshot: {
          runtime: { mode: 'cli_auth', droidPath: '/bin/droid', apiKeyConfigured: false },
          sessions: [],
          children: [],
          processes: {},
          persistence: { durable: true, hadUnflushedWork: false },
          interrupted: [],
          approvals: [],
          questions: [],
          secrets: [],
        },
      }),
    );
  };
  const restart = () => {
    isRestarting = true;
    void socket?.close();
  };

  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (route) => {
      socket = route;
      if (isRestarting) announceReplacement();
      route.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
        if (!command.type.startsWith('mcp.') || !('requestId' in command)) return;
        mcpCommands.push(command);
        if (loseNextMcpCommand) {
          loseNextMcpCommand = false;
          restart();
          return;
        }
        emit({
          type: 'mcp.catalog',
          requestId: command.requestId,
          servers: [sentry],
          tools: [],
          summary: { total: 1, connected: 1, connecting: 0, failed: 0, disabled: 0 },
          groups: [{ owner: 'droidex', state: 'ready' }],
        });
      });
    },
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings' }).fill('MCP servers');
  const refresh = page.getByRole('button', { name: 'Refresh MCP servers', exact: true });
  await expect(refresh).toBeEnabled();
  const sentBefore = mcpCommands.length;
  return {
    refresh,
    toggle: page.getByRole('switch', { name: 'sentry in Droid' }),
    notice: page.getByText(/restarted before confirming/),
    mcpCommandsSince: () => mcpCommands.slice(sentBefore).map((command) => command.type),
    restartOnNextMcpCommand: () => {
      loseNextMcpCommand = true;
    },
  };
}

test('a change lost with a replaced sidecar is not replayed', async ({ page }) => {
  const mcp = await openMcpSettings(page);

  mcp.restartOnNextMcpCommand();
  await mcp.toggle.click();

  await expect(mcp.notice).toBeVisible();
  await expect(mcp.refresh).toBeEnabled();
  await expect(mcp.toggle).toBeEnabled();
  expect(mcp.mcpCommandsSince()).toEqual(['mcp.toggle', 'mcp.list']);
});
