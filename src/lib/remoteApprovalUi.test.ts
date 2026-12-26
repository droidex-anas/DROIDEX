import assert from 'node:assert/strict';
import test from 'node:test';
import { remoteApprovalView } from './remoteApprovalUi';

test('a pairing request reads as a device, its id and its trust', () => {
  assert.deepEqual(
    remoteApprovalView({
      title: 'Approve Safari on iPhone (iOS 19)?',
      detail: 'Device 1a2b3c4d5e6f · 7 days',
    }),
    {
      name: 'Safari on iPhone (iOS 19)',
      device: 'phone',
      facts: [
        { label: 'Device ID', value: '1a2b3c4d5e6f' },
        { label: 'Trusted for', value: '7 days' },
      ],
    },
  );
  assert.equal(
    remoteApprovalView({ title: 'Approve Safari on iPad?', detail: '' }).device,
    'tablet',
  );
  assert.equal(
    remoteApprovalView({ title: 'Approve Chrome on Mac?', detail: '' }).device,
    'computer',
  );
});

test('a request worded another way is shown as it came', () => {
  assert.deepEqual(remoteApprovalView({ title: 'New device', detail: 'From the relay' }), {
    name: 'New device',
    device: 'computer',
    facts: [{ label: 'Request', value: 'From the relay' }],
  });
});
