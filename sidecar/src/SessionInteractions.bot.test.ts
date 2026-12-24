import assert from 'node:assert/strict';
import test from 'node:test';

import { botToolSet } from './bot/botMcpServer.js';
import { COMPUTER_USE_CONFIRMATION } from './computerUse/computerUsePolicy.js';
import {
  approvalRequests,
  createInteractionsHarness,
  latestApprovalRequest,
  permissionInput,
} from './testing/sessionInteractionsSupport.js';

test('a Bot reader runs only its own role tools, the browser and computer use at every autonomy, and is refused any other step without a card', async () => {
  for (const autonomy of ['off', 'low', 'medium', 'high'] as const) {
    const harness = createInteractionsHarness();
    const reader = harness.addLiveSession('reader');
    reader.summary.autonomy = autonomy;
    reader.summary.botTools = botToolSet('reader');
    const interactions = harness.interactions.interactionsFor({ id: 'reader' });
    const ask = (serverName: string, toolName: string) =>
      interactions.requestApproval({
        request: {
          appSessionId: 'reader',
          requestId: toolName,
          kind: 'mcp',
          canAlwaysAllow: true,
          title: toolName,
          detail: '{}',
          raw: {},
        },
        confirmationType: 'mcp_tool',
        mcpTools: [{ serverName, toolName }],
      });
    assert.equal(await ask('droidex-bot', 'report'), 'proceed_once');
    assert.equal(await ask('droidex-browser', 'browser_click'), 'proceed_once');
    assert.equal(await ask('droidex_computer', 'computer_use'), 'proceed_once');
    assert.equal(await ask('droidex-browser', 'load_tools'), 'proceed_once');
    // Home's tool, an ordinary chat tool and the Library are not a reader's, and nobody could answer a card.
    assert.deepEqual(
      await Promise.all([
        ask('droidex-bot', 'item_save'),
        ask('droidex-sessions', 'session_list'),
        ask('droidex-library', 'memory_search'),
      ]),
      ['refuse', 'refuse', 'refuse'],
    );
    // Droid asks for a web page as if it were a command, in the same words a command could have.
    const askDroid = (name: string) =>
      interactions.requestApproval({
        request: {
          ...{ appSessionId: 'reader', requestId: name, title: '', detail: '' },
          ...{ kind: 'exec', canAlwaysAllow: true },
          raw: {
            toolUses: [
              {
                toolUse: { name },
                details: { type: 'exec', fullCommand: 'Fetch URL: https://x.y' },
              },
            ],
          },
        },
        confirmationType: 'exec',
      });
    assert.equal(await askDroid('FetchUrl'), 'proceed_once');
    assert.equal(await askDroid('Execute'), 'refuse');
    assert.equal(approvalRequests(harness.emitted).length, 0);
  }
});

test("computer use's card for an app waits for the user in every Bot chat, whatever Bot would allow", async () => {
  for (const role of ['home', 'reader', 'writer'] as const) {
    const harness = createInteractionsHarness();
    const live = harness.addLiveSession(role);
    live.summary.autonomy = 'high';
    live.summary.botTools = botToolSet(role);
    harness.interactions.allowBotStep = () => true;
    harness.interactions.consumeBotGrant = () => Promise.resolve(true);
    // Only the user's answer may reach it, so it has to be open before anything is awaited.
    const card = harness.interactions.interactionsFor({ id: role }).requestApproval({
      request: {
        appSessionId: role,
        requestId: 'app-1',
        kind: 'mcp',
        canAlwaysAllow: true,
        title: 'Use Notes',
        detail: 'Click Save in Notes',
        raw: { toolName: 'computer_use' },
      },
      confirmationType: COMPUTER_USE_CONFIRMATION,
      signature: 'app-1',
    });
    assert.equal(latestApprovalRequest(harness.emitted).requestId, 'app-1');
    await harness.interactions.respondToApproval(role, 'app-1', 'proceed_once');
    assert.equal(await card, 'proceed_once');
  }
});

test("a Bot session's native steps are reviewed unless listed, and allowed once at most", async () => {
  for (const autonomy of ['off', 'low', 'medium', 'high'] as const) {
    const harness = createInteractionsHarness();
    const writer = harness.addLiveSession('writer');
    writer.summary.autonomy = autonomy;
    writer.summary.botTools = botToolSet('writer');
    const interactions = harness.interactions.interactionsFor({ id: 'writer' });
    const review = interactions.requiresApprovalReview;
    assert.equal(review?.('other', { toolName: 'Read', input: {} }), false);
    // The Project classifier would let these by; a Bot session's list does not.
    assert.equal(review?.('exec', permissionInput('ls', 'ls')), true);
    assert.equal(review?.('other', { permissions: { network: {} } }), true);
    assert.equal(review?.('mcp', { toolName: 'mcp__droidex-bot__report' }), true);

    const step = interactions.requestApproval({
      request: {
        appSessionId: 'writer',
        requestId: 'exec-1',
        kind: 'exec',
        canAlwaysAllow: true,
        title: 'Run tests',
        detail: 'npm test',
        raw: {},
      },
      confirmationType: 'exec',
      signature: 'exec::npm test',
    });
    assert.equal(latestApprovalRequest(harness.emitted).canAlwaysAllow, false);
    await harness.interactions.respondToApproval('writer', 'exec-1', 'proceed_always');
    assert.equal(await step, 'proceed_once');
  }
  const harness = createInteractionsHarness();
  harness.addLiveSession('chat');
  const ordinary = harness.interactions.interactionsFor({ id: 'chat' });
  assert.equal(ordinary.requiresApprovalReview?.('exec', permissionInput('ls', 'ls')), false);
});

test("a step in the user's own chat runs without a card once Bot allows it for them, and a Project worker's never does", async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('chat');
  harness.addLiveSession('worker').summary.projectTools = 'worker-1';
  harness.interactions.allowBotStep = () => true;
  const ask = (id: string) =>
    harness.interactions.interactionsFor({ id }).requestApproval({
      request: {
        ...{ appSessionId: id, requestId: id, title: 'Run tests', detail: 'npm test' },
        ...{ kind: 'exec', canAlwaysAllow: true, raw: {} },
      },
      confirmationType: 'exec',
    });
  assert.equal(await ask('chat'), 'proceed_once');
  const held = ask('worker');
  assert.equal(latestApprovalRequest(harness.emitted).requestId, 'worker');
  await harness.interactions.respondToApproval('worker', 'worker', 'refuse');
  assert.equal(await held, 'refuse');
});
