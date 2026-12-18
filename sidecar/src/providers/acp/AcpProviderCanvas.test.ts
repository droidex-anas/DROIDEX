import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { McpServerConfig } from '@factory/droid-sdk';
import type { ProviderInteractions } from '../interactions.js';
import { AcpHarnessProvider } from './AcpHarnessProvider.js';
import { ACP_HARNESSES } from './acpAgents.js';
import { acpFixture as fixture, acpRequests as requests } from './acpTestFixture.js';

function interactions(): ProviderInteractions {
  return {
    isActive: () => true,
    cancelPending: () => undefined,
    requestApproval: () => Promise.resolve('cancel'),
    requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
  };
}

function openInput(cwd: string, mcpServers: McpServerConfig[]) {
  return {
    cwd,
    appSessionId: 'app-1',
    autonomy: 'off' as const,
    interactionMode: 'auto' as const,
    mcpServers,
    interactions: interactions(),
  };
}

function canvas(): McpServerConfig {
  return {
    name: 'droidex-canvas',
    type: 'http',
    url: 'http://127.0.0.1:3000/mcp',
    headers: [],
  };
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

test('an ACP session rejects design mode when Canvas MCP is unsupported', async (t) => {
  const cwd = await fixture(t, 'OPENCODE_PATH');
  await writeFile(join(cwd, 'no-mcp'), '');

  await assert.rejects(
    new AcpHarnessProvider(ACP_HARNESSES.opencode).create({
      ...openInput(cwd, [canvas()]),
      ownedMcpServerNames: ['droidex-canvas'],
      sessionPurpose: 'design',
    }),
    /cannot open a Design chat because DROIDEX Canvas MCP tools are unavailable/,
  );
  assert.equal(
    (await requests(cwd)).some((request) => request.method === 'session/new'),
    false,
  );
});

async function promptContext(cwd: string): Promise<string> {
  const prompt = (await requests(cwd)).find((request) => request.method === 'session/prompt')
    ?.params?.prompt;
  if (!Array.isArray(prompt)) return '';
  return prompt
    .flatMap((block) => {
      if (typeof block !== 'object' || block === null) return [];
      const candidate = block as { annotations?: { audience?: string[] }; text?: string };
      return candidate.annotations?.audience?.includes('assistant') ? [candidate.text ?? ''] : [];
    })
    .join('\n');
}

async function promptWithDesignSystem(t: TestContext, canvasMcp: boolean): Promise<string> {
  const cwd = await fixture(t, 'OPENCODE_PATH');
  if (!canvasMcp) await writeFile(join(cwd, 'no-mcp'), '');
  const session = await new AcpHarnessProvider(ACP_HARNESSES.opencode).create({
    ...openInput(cwd, [canvas()]),
    ownedMcpServerNames: ['droidex-canvas'],
    appDesignSystem: { id: 'droidex', version: 1, mode: 'light' },
  });
  await collect(session.stream('build the app'));
  await session.close();
  return promptContext(cwd);
}

test('design-system guidance omits the Canvas check only when Canvas MCP is absent', async (t) => {
  const unsupported = await promptWithDesignSystem(t, false);
  assert.match(unsupported, /read AGENTS\.md and DESIGN\.md/);
  assert.equal(unsupported.includes('design_system_check'), false);

  const attached = await promptWithDesignSystem(t, true);
  assert.match(attached, /read AGENTS\.md and DESIGN\.md/);
  assert.equal(attached.includes('design_system_check'), true);
});
