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
  let sent = Promise.resolve();
  // Waiting for each answer, which can take half a second, would turn a tap into a long press.
  const put = (phase, x, y) => {
    sent = Promise.all([sent, engine.input({ type: 'touch', phase, x, y })]);
    sent.catch(() => {});
  };
  put('begin', start.x, start.y);
  const beganAt = performance.now();
  let part = 0;
  while (part < 1) {
    await delay(MOVE_MS);
    part = Math.min(1, (performance.now() - beganAt) / lasting);
    put('move', start.x + (end.x - start.x) * part, start.y + (end.y - start.y) * part);
  }
  put('end', end.x, end.y);
  await sent;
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
