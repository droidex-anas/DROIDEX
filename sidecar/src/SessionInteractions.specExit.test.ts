import assert from 'node:assert/strict';
import test from 'node:test';

import { ToolConfirmationOutcome } from '@factory/droid-sdk';

import { deferred } from './testing/deferred.js';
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
