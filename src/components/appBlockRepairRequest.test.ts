import assert from 'node:assert/strict';
import test from 'node:test';
import { requestAppBlockRepair } from './appBlockRepairRequest';

test('repair does not send if the conversation becomes unavailable while preparing', async () => {
  let allowed = true;
  let finishPreparation = () => {};
  const preparation = new Promise<void>((resolve) => {
    finishPreparation = resolve;
  });
  const request = requestAppBlockRepair({
    canSend: () => allowed,
    prepare: () => preparation,
    send: () => assert.fail('Must not send to a switched, closed, or busy session'),
  });
  allowed = false;
  finishPreparation();
  await assert.rejects(request, /chat changed/);
});
