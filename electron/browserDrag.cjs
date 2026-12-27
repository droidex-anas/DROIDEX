// A drag from one point of the page to another. The browser's own drag and
// drop would carry the user's pointer along, so it is held back and played to
// the page instead.

const STEPS = 12;
const STEP_MS = 16;

// `ready` runs before each move and throws when the gesture has to stop;
// `stillOn` says whether the page that took the press is still there.
async function dragOn(dbg, { from, to, ready, stillOn }) {
  let carried;
  let isOver = false;
  const onMessage = (_event, method, params) => {
    if (method === 'Input.dragIntercepted') carried = params.data;
  };
  const mouse = (type, { x, y }) =>
    dbg.sendCommand('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: type === 'mouseMoved' ? 0 : 1,
    });
  const carry = (type, { x, y }) =>
    dbg.sendCommand('Input.dispatchDragEvent', { type, x, y, data: carried });

  dbg.on('message', onMessage);
  let at = from;
  let isPressed = false;
  let isDropped = false;
  try {
    await dbg.sendCommand('Input.setInterceptDrags', { enabled: true });
    await ready();
    isPressed = true;
    await mouse('mousePressed', from);
    for (let step = 1; step <= STEPS; step++) {
      await ready();
      at = between(from, to, step / STEPS);
      if (!carried) await mouse('mouseMoved', at);
      if (carried && !isOver) {
        await carry('dragEnter', at);
        isOver = true;
      }
      if (carried) await carry('dragOver', at);
      await new Promise((resolve) => setTimeout(resolve, STEP_MS));
    }
    if (carried) {
      await carry('drop', at);
      isDropped = true;
    }
  } finally {
    // The checks and the release can reject once the frame's session is gone.
    try {
      if (isPressed && (await stillOn())) {
        if (carried && !isDropped) await carry('dragCancel', at).catch(() => undefined);
        await mouse('mouseReleased', at);
      }
    } finally {
      dbg.removeListener('message', onMessage);
      await dbg.sendCommand('Input.setInterceptDrags', { enabled: false }).catch(() => undefined);
    }
  }
}

function between(from, to, part) {
  return {
    x: Math.round(from.x + (to.x - from.x) * part),
    y: Math.round(from.y + (to.y - from.y) * part),
  };
}

module.exports = { dragOn };
