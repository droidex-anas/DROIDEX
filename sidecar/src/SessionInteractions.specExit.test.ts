import assert from 'node:assert/strict';
import test from 'node:test';

import { ToolConfirmationOutcome } from '@factory/droid-sdk';

import { deferred } from './testing/deferred.js';
import { createSessionManagerTestContext } from './testing/sessionManagerTestContext.js';
import {
  createInteractionsHarness,
  latestApprovalRequest,
  specApprovalInput,
} from './testing/sessionInteractionsSupport.js';

/** A Spec chat whose approved plan is still waiting on the provider to leave planning. */
function approvingPlan() {
  const exit = deferred();
  const h = createInteractionsHarness({ providerExit: exit.promise });
  const live = h.addLiveSession('app-spec');
  live.summary.interactionMode = 'spec';
  const pending = Promise.resolve(
    h.permissionHandler({ id: 'app-spec' })(specApprovalInput('plan')),
  );
  const { requestId } = latestApprovalRequest(h.emitted);
  const responding = h.interactions.respondToApproval('app-spec', requestId, 'proceed_once');
  return { h, live, pending, responding, leavePlanning: () => exit.resolve() };
}

test('closing a chat while its plan leaves Spec declines the plan and keeps the chat in Spec', async () => {
  const { h, live, pending, responding, leavePlanning } = approvingPlan();
  live.closePromise = Promise.resolve();
  leavePlanning();

  assert.equal(await responding, false);
  assert.equal(await pending, ToolConfirmationOutcome.Cancel);
  assert.equal(live.summary.interactionMode, 'spec');
  assert.deepEqual(h.trace, ['provider:auto']);
});

test('Stop while a plan leaves Spec puts the open session back into Spec', async () => {
  const { h, live, pending, responding, leavePlanning } = approvingPlan();
  h.interactions.cancelPending('app-spec');
  assert.equal(await pending, ToolConfirmationOutcome.Cancel);
  leavePlanning();

  assert.equal(await responding, false);
  assert.equal(live.summary.interactionMode, 'spec');
  assert.deepEqual(h.trace, ['provider:auto', 'provider:spec']);
});
test('Stop right after the provider leaves planning declines the plan and keeps the chat in Spec', async () => {
  const exit = deferred();
  const h = createInteractionsHarness({ providerExit: exit.promise });
  const live = h.addLiveSession('app-spec');
  live.summary.interactionMode = 'spec';
  const pending = Promise.resolve(
    h.permissionHandler({ id: 'app-spec' })(specApprovalInput('plan')),
  );
  const { requestId } = latestApprovalRequest(h.emitted);
  const responding = h.interactions.respondToApproval('app-spec', requestId, 'proceed_once');
  // Registered after the approval started waiting, so the Stop runs in the
  // turn right after the provider's switch resolves, before anything settles.
  const stopped = exit.promise.then(() => {
    h.interactions.cancelPending('app-spec');
  });
  exit.resolve();
  await stopped;

  assert.equal(await responding, false);
  assert.equal(await pending, ToolConfirmationOutcome.Cancel);
  assert.equal(live.summary.interactionMode, 'spec');
  assert.deepEqual(h.trace, ['provider:auto', 'provider:spec']);
});
test(
  'Stop while an approved plan leaves Spec keeps the Droid chat and its saved summary in Spec',
  { timeout: 10_000 },
  async () => {
    const h = createSessionManagerTestContext();
    try {
      await h.create({
        sessionPurpose: 'chat',
        clientRef: 'spec-stop',
        title: 'Spec stop',
        goal: 'go',
        interactionMode: 'spec',
        autonomy: 'low',
      });
      await h.waitForIdle();
      const provider = h.provider.session('provider-1');
      const exit = deferred();
      const modes: string[] = [];
      const write = provider.updateSettings.bind(provider);
      provider.updateSettings = async (settings) => {
        if (settings.interactionMode === 'auto') {
          modes.push('auto');
          await exit.promise;
        }
        return write(settings);
      };
      const enterSpec = provider.enterSpecMode.bind(provider);
      provider.enterSpecMode = (...args) => {
        modes.push('spec');
        return enterSpec(...args);
      };
      const handler = provider.handlers.permissionHandler;
      assert.ok(handler);
      const pending = Promise.resolve(handler(specApprovalInput('stopped-plan')));
      const request = latestApprovalRequest(h.events);
      const answering = h.handle({
        type: 'approval.respond',
        appSessionId: request.appSessionId,
        requestId: request.requestId,
        outcome: 'proceed_once',
      });
      await h.handle({ type: 'session.interrupt', appSessionId: request.appSessionId });
      assert.equal(await pending, ToolConfirmationOutcome.Cancel);
      exit.resolve();
      await answering;

      assert.deepEqual(modes, ['auto', 'spec']);
      assert.equal(h.manager.sessionSummary(request.appSessionId)?.interactionMode, 'spec');
      assert.notEqual(
        h.history.summaryPatchesAndHidden().patches.get('provider-1')?.interactionMode,
        'auto',
      );
    } finally {
      await h.dispose();
    }
  },
);
