import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { canvasMotion, motionFor } from './canvasMotion';
import { useCanvasMotion } from './useCanvasMotion';

// framer-motion answers `null` until it has read the media query, which is what
// a server render sees. Full motion is the only honest reading of "not known
// yet": a comparison flipped to `!== false` here would flatten the whole feature
// for everybody, which is why this is worth pinning.
test('an unread reduced-motion preference leaves full motion', () => {
  let resolved: unknown = null;

  function Probe() {
    resolved = useCanvasMotion();
    return null;
  }

  renderToStaticMarkup(createElement(Probe));
  assert.equal(resolved, canvasMotion);
});

test('reduced motion zeroes every duration and distance token', () => {
  const reduced = motionFor(true);
  const measured = Object.keys(canvasMotion).filter(
    (token) => token.endsWith('Ms') || token.endsWith('Px'),
  );
  assert.ok(measured.length > 0);
  for (const token of measured) {
    const key = token as keyof typeof canvasMotion;
    assert.ok((canvasMotion[key] as number) > 0, `${token} should have a default duration`);
    assert.equal(reduced[key], 0, `${token} should be immediate under reduced motion`);
  }
  assert.deepEqual(reduced.ease, canvasMotion.ease);
  assert.equal(reduced.easeCss, canvasMotion.easeCss);
});
