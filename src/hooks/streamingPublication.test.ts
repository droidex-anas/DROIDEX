import assert from 'node:assert/strict';
import test from 'node:test';

import { textEvent } from '../test/textEvent';
import { isDeferrableOffScreenTranscript } from './streamingPublication';

test('an uncommitted session streaming delta stays on the fast lane', () => {
  const event = textEvent('first-delta', { appSessionId: 'new-session' });
  let visibilityChecks = 0;
  const isChatInView = () => {
    visibilityChecks += 1;
    return false;
  };

  assert.equal(isDeferrableOffScreenTranscript(event, {}, isChatInView), false);
  assert.equal(visibilityChecks, 0);
  assert.equal(isDeferrableOffScreenTranscript(event, { 'new-session': {} }, isChatInView), true);
  assert.equal(
    isDeferrableOffScreenTranscript(event, { 'new-session': {} }, () => true),
    false,
  );
});
