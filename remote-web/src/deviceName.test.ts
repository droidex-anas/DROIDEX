import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeDevice } from './deviceName';

describe('describeDevice', () => {
  it('identifies iPhone Safari using the Version token', () => {
    const name = describeDevice({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
      maxTouchPoints: 5,
    });
    assert.equal(name, 'Safari on iPhone (iOS 26)');
  });

  it('omits untrusted frozen iOS 18_6 OS token when Version is absent', () => {
    const name = describeDevice({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
      maxTouchPoints: 5,
    });
    assert.equal(name, 'Chrome on iPhone');
  });

  it('detects iPadOS desktop-mode Macintosh user agents via maxTouchPoints', () => {
    const name = describeDevice({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
      maxTouchPoints: 5,
    });
    assert.equal(name, 'Safari on iPad (iPadOS 18)');
  });

  it('uses high-entropy hints on reduced Chrome Android user agents', () => {
    const name = describeDevice({
      userAgent:
        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      maxTouchPoints: 5,
      model: 'Pixel 9 Pro',
      platformVersion: '15.0.0',
    });
    assert.equal(name, 'Chrome on Pixel 9 Pro (Android 15)');
  });

  it('falls back to generic Android phone without version on reduced UA with no hints', () => {
    const name = describeDevice({
      userAgent:
        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      maxTouchPoints: 5,
    });
    assert.equal(name, 'Chrome on Android phone');
  });

  it('identifies desktop browsers and unknown fallbacks', () => {
    assert.equal(
      describeDevice({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
        maxTouchPoints: 0,
      }),
      'Edge on Mac',
    );
    assert.equal(
      describeDevice({ userAgent: 'CustomAgent/1.0', maxTouchPoints: 0 }),
      'Web browser',
    );
  });
});
