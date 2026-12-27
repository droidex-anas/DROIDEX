const { setTimeout: delay } = require('node:timers/promises');

const MOVE_MS = 16;
const DRAG_MS = 300;

/**
 * Plays an agent's tap or drag on a screen. Its places are elements of the last
 * read or points of the screen as it is shown.
 */
async function playTouch(engine, { screen, lastRead }, { from, to, seconds }) {
  const start = placeOf(from, screen, lastRead);
  const end = to ? placeOf(to, screen, lastRead) : start;
  const lasting = seconds === undefined ? (to ? DRAG_MS : 0) : seconds * 1000;
  const put = (phase, x, y) => engine.input({ type: 'touch', phase, x, y });
  await put('begin', start.x, start.y);
  try {
    const beganAt = performance.now();
    let part = 0;
    while (part < 1) {
      await delay(MOVE_MS);
      part = Math.min(1, (performance.now() - beganAt) / lasting);
      await put('move', start.x + (end.x - start.x) * part, start.y + (end.y - start.y) * part);
    }
  } finally {
    await put('end', end.x, end.y);
  }
}

/** From 0 to 1 across the screen. */
function placeOf(target, { width, height }, lastRead) {
  if (!('ref' in target)) {
    const isInside = target.x >= 0 && target.x <= width && target.y >= 0 && target.y <= height;
    if (!isInside)
      throw new Error(`That point is off the screen, which is ${width} by ${height} points.`);
    return { x: target.x / width, y: target.y / height };
  }
  const element = lastRead?.find(({ ref }) => ref === target.ref);
  if (!element) throw new Error('Read the screen again: that element is from an older read.');
  const { box } = element;
  return {
    x: middle(box.x, box.x + box.width, width) / width,
    y: middle(box.y, box.y + box.height, height) / height,
  };
}

// Of the part that is on the screen.
const middle = (from, to, limit) => (Math.max(0, from) + Math.min(limit, to)) / 2;

module.exports = { playTouch };
