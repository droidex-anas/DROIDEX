import test from 'node:test';
import assert from 'node:assert';
import { bucketToStatus } from './github';

test('bucketToStatus never reads a failed or cancelled gh check as anything but a failure', () => {
  assert.equal(bucketToStatus('pass'), 'success');
  assert.equal(bucketToStatus('SUCCESS'), 'success');
  assert.equal(bucketToStatus('fail'), 'failure');
  assert.equal(bucketToStatus('cancel'), 'failure');
  assert.equal(bucketToStatus('pending'), 'pending');
  assert.equal(bucketToStatus('skipping'), 'neutral');
});
