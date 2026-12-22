// What a step changed on the page, told in its answer so the agent need not
// read the whole page again: the lines of the page tree that are new since the
// agent's last look, and what came back or went.

const FETCH_WAIT_MS = 1_500;
const FETCH_POLL_MS = 50;
const MAX_CHARS = 2_000;
const MAX_LINE = 200;
const MAX_NAMED = 5;
// Reading a page longer than this would slow every step down.
const MAX_LINES = 5_000;
const NONE = "Nothing in the page's text or controls changed.";

function createBrowserChanges({ reading, isFetching }) {
  // Before a step, on a page the agent has not looked at as a whole.
  async function look(contents, entry) {
    if (entry.seen?.document === entry.documents) return;
    remember(entry, await reading.pageLines(contents, entry));
  }

  // Empty for another page than the one the step began on, which is all new.
  async function since(contents, entry) {
    const { seen } = entry;
    if (seen?.document !== entry.documents || seen.lines.length > MAX_LINES) return '';
    await fetched(contents, entry.action?.startedAt ?? Date.now());
    const lines = await reading.pageLines(contents, entry);
    if (seen.document !== entry.documents) return '';
    const changes = compare(seen, lines);
    remember(entry, lines);
    return changes;
  }

  // What the step asked the server for often comes back a moment later.
  async function fetched(contents, startedAt) {
    if (!isFetching(contents, startedAt)) return;
    const deadline = Date.now() + FETCH_WAIT_MS;
    while (isFetching(contents, startedAt) && Date.now() < deadline) await delay(FETCH_POLL_MS);
    // The page takes a moment to show what came back.
    await delay(FETCH_POLL_MS);
  }

  return { look, since };
}

// Keeps the page as the agent last saw it, and every element of this document
// as it was when last seen: what it is in, its own line and the text right
// inside it.
function remember(entry, lines) {
  const isSameDocument = entry.seen?.document === entry.documents;
  const elements = isSameDocument ? entry.seen.elements : new Map();
  const parentOf = parentsOf(lines);
  for (const line of lines)
    if (line.ref)
      elements.set(line.ref, { parent: parentOf.get(line)?.ref, texts: new Set([line.text]) });
  for (const line of lines)
    if (!line.ref) elements.get(parentOf.get(line)?.ref)?.texts.add(line.text);
  entry.seen = { document: entry.documents, lines, elements };
}

function compare(seen, lines) {
  const parentOf = parentsOf(lines);
  const isNew = (line) => {
    const parent = parentOf.get(line)?.ref;
    // Text has no ref of its own, so it goes by the element it is in.
    if (!line.ref) return Boolean(parent) && !seen.elements.get(parent)?.texts.has(line.text);
    const element = seen.elements.get(line.ref);
    return !element || element.parent !== parent || !element.texts.has(line.text);
  };
  const fresh = lines.filter(isNew);
  const before = refsOf(seen.lines);
  const now = refsOf(lines);
  const back = outermost(
    parentOf,
    lines,
    (line) => line.ref && !before.has(line.ref) && !isNew(line),
  );
  const texts = new Set(lines.map(({ text }) => text));
  // One drawn again, with a new ref, has not gone.
  const redrawn = new Set(
    lines.filter(({ ref }) => ref && !before.has(ref)).map(({ text }) => withoutRef(text)),
  );
  // Text that gave way to other text shows as the new text.
  const rewritten = new Set(fresh.filter(({ ref }) => !ref).map((line) => parentOf.get(line)?.ref));
  const parentBefore = parentsOf(seen.lines);
  const gone = outermost(parentBefore, seen.lines, (line) => {
    if (line.ref) return !now.has(line.ref) && !redrawn.has(withoutRef(line.text));
    return !texts.has(line.text) && !rewritten.has(parentBefore.get(line)?.ref);
  });
  const parts = [
    fresh.length && ['New or changed on the page:', ...cut(shown(fresh, parentOf))].join('\n'),
    back.length && `Back on the page: ${named(back, ({ text }) => text)}`,
    gone.length && `Gone or hidden: ${named(gone, (line) => nameOf(seen.lines, line))}`,
  ];
  return parts.filter(Boolean).join('\n') || NONE;
}

// The new lines, each under the nearest element that was there before.
function shown(fresh, parentOf) {
  const isFresh = new Set(fresh);
  const told = [];
  let under;
  for (const line of fresh) {
    let base = parentOf.get(line);
    while (isFresh.has(base)) base = parentOf.get(base);
    // The page itself goes without saying.
    const isNamed = base && parentOf.has(base);
    if (isNamed && base !== under) told.push(short(base.text));
    under = base;
    const depth = line.depth - (base?.depth ?? 0) - (isNamed ? 0 : 1);
    told.push('  '.repeat(Math.max(0, depth)) + short(line.text));
  }
  return told;
}

function parentsOf(lines) {
  const parentOf = new Map();
  const open = [];
  for (const line of lines) {
    while (open.length && open.at(-1).depth >= line.depth) open.pop();
    if (open.length) parentOf.set(line, open.at(-1));
    open.push(line);
  }
  return parentOf;
}

// The lines that `matches`, without those inside another one that does.
function outermost(parentOf, lines, matches) {
  const matching = new Set(lines.filter(matches));
  return [...matching].filter((line) => !matching.has(parentOf.get(line)));
}

function refsOf(lines) {
  return new Set(lines.map(({ ref }) => ref).filter(Boolean));
}

function withoutRef(text) {
  return text.replace(/ \[ref=e\d+\]/, '');
}

// An element with no name of its own goes by the first thing inside it.
function nameOf(lines, line) {
  const name = withoutRef(line.text);
  const inside = lines[lines.indexOf(line) + 1];
  if (name.includes('"') || !(inside?.depth > line.depth)) return name;
  return `${name} with ${withoutRef(inside.text).replace(/^- /, '')}`;
}

function named(lines, textOf) {
  const names = lines.slice(0, MAX_NAMED).map((line) => short(textOf(line)).replace(/^- /, ''));
  const more = lines.length - names.length;
  return names.join(', ') + (more ? `, and ${more} more` : '');
}

function cut(told) {
  let length = 0;
  const fits = told.findIndex((line) => (length += line.length + 1) > MAX_CHARS);
  if (fits === -1) return told;
  return [
    ...told.slice(0, fits),
    `… (${told.length - fits} lines more; browser_read_page has them)`,
  ];
}

function short(text) {
  return text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { createBrowserChanges, remember };
