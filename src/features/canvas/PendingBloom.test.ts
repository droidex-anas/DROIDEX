import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { PendingBloom } from './PendingBloom';
import { motionFor, type CanvasActivityStage } from './canvasMotion';

function render(stage: CanvasActivityStage, visible: boolean, reducedMotion: boolean): string {
  return renderToStaticMarkup(
    createElement(PendingBloom, { stage, visible, motion: motionFor(reducedMotion) }),
  );
}

test('a busy visible frame shimmers its stage on the motion loop it was given', () => {
  const motion = { ...motionFor(false), busyLoopMs: 1234 };
  const markup = renderToStaticMarkup(
    createElement(PendingBloom, { stage: 'building', visible: true, motion }),
  );
  assert.match(markup, /canvas-bloom-label/);
  assert.match(markup, /animation-duration:1234ms/);
  assert.match(markup, /animation-play-state:running/);
  assert.match(markup, /Building/);
});

test('an offscreen frame pauses the shimmer instead of looping', () => {
  const markup = render('building', false, false);
  assert.match(markup, /animation-play-state:paused/);
  assert.doesNotMatch(markup, /animation-play-state:running/);
});

test('reduced motion leaves a static stage label', () => {
  const markup = render('building', true, true);
  assert.doesNotMatch(markup, /canvas-bloom-label/);
  assert.doesNotMatch(markup, /animation/);
  assert.match(markup, /Building/);
});

test('active stages shimmer and settled stages do not', () => {
  for (const [stage, label] of [
    ['writing', 'Writing'],
    ['building', 'Building'],
  ] as const) {
    const markup = render(stage, true, false);
    assert.match(markup, /canvas-bloom-label/, stage);
    assert.match(markup, new RegExp(label));
  }
  for (const [stage, label] of [
    ['queued', 'Queued'],
    ['ready', 'Ready'],
    ['failed', 'Failed'],
    ['cancelled', 'Cancelled'],
  ] as const) {
    const markup = render(stage, true, false);
    assert.doesNotMatch(markup, /canvas-bloom-label/, stage);
    assert.match(markup, new RegExp(label));
  }
});
