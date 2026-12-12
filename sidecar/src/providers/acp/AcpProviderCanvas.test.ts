import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { McpServerConfig } from '@factory/droid-sdk';
import type { ProviderInteractions } from '../interactions.js';
import { AcpProvider } from './AcpProvider.js';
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

test('pi rejects a design session when Canvas MCP is unsupported', async (t) => {
  const cwd = await fixture(t, 'PI_ACP_PATH');

  await assert.rejects(
    new AcpProvider(ACP_HARNESSES.pi).create({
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

async function promptWithDesignSystem(
  t: TestContext,
  agent: (typeof ACP_HARNESSES)[keyof typeof ACP_HARNESSES],
  executableEnv: string,
): Promise<string> {
  const cwd = await fixture(t, executableEnv);
  const session = await new AcpProvider(agent).create({
    ...openInput(cwd, [canvas()]),
    ownedMcpServerNames: ['droidex-canvas'],
    leadsProject: true,
    appDesignSystem: { id: 'droidex', version: 1, mode: 'light' },
  });
  await collect(session.stream('build the app'));
  await session.close();
  return promptContext(cwd);
}

test('design-system guidance omits the Canvas check only when Canvas MCP is absent', async (t) => {
  const unsupported = await promptWithDesignSystem(t, ACP_HARNESSES.pi, 'PI_ACP_PATH');
  assert.match(unsupported, /# You lead a DROIDEX project/);
  assert.match(unsupported, /read AGENTS\.md and DESIGN\.md/);
  assert.equal(unsupported.includes('design_system_check'), false);

  const attached = await promptWithDesignSystem(t, ACP_HARNESSES.opencode, 'OPENCODE_PATH');
  assert.match(attached, /# You lead a DROIDEX project/);
  assert.match(attached, /read AGENTS\.md and DESIGN\.md/);
  assert.equal(attached.includes('design_system_check'), true);
});
