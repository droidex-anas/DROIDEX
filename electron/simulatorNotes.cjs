const { randomUUID } = require('node:crypto');

const LONGEST_TEXT = 140;

/** An agent's note on an element of the last read or an area of the screen as it is shown. */
function noteFrom({ ref, area, text }, { screen, lastRead }) {
  const words = typeof text === 'string' ? text.trim() : '';
  if (!words || words.length > LONGEST_TEXT)
    throw new Error(`A note needs a text of at most ${LONGEST_TEXT} characters.`);
  if ((ref === undefined) === (area === undefined))
    throw new Error('Point at either an element or an area.');
  const id = randomUUID();
  if (area) return { id, text: words, box: checkedArea(area, screen) };
  const element = lastRead?.find((found) => found.ref === ref);
  if (!element) throw new Error('Read the screen again: that element is from an older read.');
  const box = visiblePart(element.box, screen);
  if (!box) throw new Error('That element is off the screen.');
  return { id, text: words, box, element };
}

function checkedArea({ x, y, width, height }, screen) {
  const isInside =
    [x, y, width, height].every(Number.isFinite) &&
    x >= 0 &&
    y >= 0 &&
    width > 0 &&
    height > 0 &&
    x + width <= screen.width &&
    y + height <= screen.height;
  if (!isInside)
    throw new Error(
      `That area is not inside the screen, which is ${screen.width} by ${screen.height} points.`,
    );
  return { x, y, width, height };
}

function visiblePart(box, screen) {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const width = Math.min(screen.width, box.x + box.width) - x;
  const height = Math.min(screen.height, box.y + box.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** The notes whose element is still on the screen, moved to where it is now. */
function stillThere(notes, elements, screen) {
  return notes.flatMap((note) => {
    if (!note.element) return [note];
    const element = nearest(
      elements.filter((found) => isSame(found, note.element)),
      note.element.box,
    );
    const box = element && visiblePart(element.box, screen);
    return box ? [{ ...note, element, box }] : [];
  });
}

// Refs are new with each read. Rows of a list can share the rest.
const isSame = (a, b) =>
  a.role === b.role &&
  a.identifier === b.identifier &&
  (a.identifier !== undefined || a.label === b.label);

const nearest = (elements, { x, y }) => {
  const distance = ({ box }) => Math.hypot(box.x - x, box.y - y);
  return elements.toSorted((a, b) => distance(a) - distance(b)).at(0);
};

module.exports = { noteFrom, stillThere };
