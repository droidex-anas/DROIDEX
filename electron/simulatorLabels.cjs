// Finds the line that an element's label is written on, for an app that is not
// traced. The same words can stand anywhere, so this is a guess at best.
const fs = require('node:fs/promises');
const path = require('node:path');

const MOST_FILES = 5_000;
const MOST_CANDIDATES = 5;
const SKIPPED = new Set(['node_modules', 'Pods', 'Carthage', 'DerivedData', 'build']);
const TYPE = /^(\s*)(?:[\w@()]+\s+)*?(?:struct|class|enum|actor|extension)\s+([\w.]+)/;
const LITERAL = /"((?:[^"\\]|\\.)+)"/g;
/** The call that a literal is the first of, or a named part of, as in `Label(` and `Button(title: `. */
const CALL = /([\w]+)\(\s*(?:\w+:\s*)?$/;
const ESCAPES = { n: '\n', t: '\t', '"': '"', '\\': '\\' };

/** What makes an element of each role, most often. */
const KINDS = {
  button: ['Button', 'NavigationLink', 'Link', 'Menu', 'Text', 'Label', 'accessibilityLabel'],
  heading: ['navigationTitle', 'Section', 'Text'],
  text: ['Text', 'Label', 'LabeledContent'],
  image: ['Image', 'accessibilityLabel'],
  switch: ['Toggle'],
  slider: ['Slider', 'accessibilityLabel'],
  tab: ['Tab', 'Label'],
  'text field': ['TextField'],
  'secure text field': ['SecureField'],
  'pop up button': ['Picker', 'Menu'],
};

/** Reads the literals in a project's Swift files, as `{ words, file, line, text, component, call }` by their words. */
async function readLabels(folder) {
  const files = await swiftFiles(folder);
  const labels = await Promise.all(
    // One that has been removed since holds none.
    files.map(async (file) =>
      labelsIn(await fs.readFile(path.join(folder, file), 'utf8').catch(() => ''), file),
    ),
  );
  return Map.groupBy(labels.flat(), ({ words }) => words);
}

async function swiftFiles(folder) {
  const found = [];
  const folders = [''];
  for (const at of folders) {
    // One that is gone or closed to DROIDEX has no files to look in.
    const entries = await fs
      .readdir(path.join(folder, at), { withFileTypes: true })
      .catch(() => []);
    for (const entry of entries) {
      const name = path.join(at, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED.has(entry.name))
        folders.push(name);
      if (entry.isFile() && name.endsWith('.swift')) found.push(name);
      if (found.length >= MOST_FILES) return found;
    }
  }
  return found;
}

function labelsIn(source, file) {
  const labels = [];
  const types = []; // around the line, with how far each is indented
  let before = '';
  for (const [index, line] of source.split('\n').entries()) {
    const text = line.trim();
    const [, indent, name] = TYPE.exec(line) ?? [];
    const depth = line.length - line.trimStart().length;
    while (text && types.length > 0 && depth <= types.at(-1).depth) types.pop();
    if (name) types.push({ name, depth: indent.length });
    if (!text.startsWith('//')) {
      for (const { 1: raw, index: start } of line.matchAll(LITERAL)) {
        // What stands in for a value is not in the label.
        if (raw.includes('\\(')) continue;
        labels.push({
          words: raw.replace(/\\(.)/g, (escape, letter) => ESCAPES[letter] ?? escape).trim(),
          file,
          line: index + 1,
          text,
          component: types.at(-1)?.name ?? '',
          call: CALL.exec(before + line.slice(0, start))?.[1],
        });
      }
    }
    if (text) before = `${text}\n`;
  }
  return labels;
}

/**
 * Where an element's label may be written. The one clear winner is `source`, and
 * without one there are only candidates. Ranked by whether the call makes such
 * elements, then by how many other labels on the screen are in the same type.
 */
function findLabel(labels, element, elements) {
  const found = labels.get(element.label?.trim()) ?? [];
  const others = new Set(elements.map(({ label }) => label?.trim()));
  others.delete(element.label?.trim());
  const nearby = (component) =>
    others
      .values()
      .filter((words) => labels.get(words)?.some((at) => at.component === component))
      .toArray().length;
  const ranked = found
    .map((label) => ({
      label,
      isKind: KINDS[element.role.toLowerCase()]?.includes(label.call) ?? false,
      around: nearby(label.component),
    }))
    .toSorted((a, b) => b.isKind - a.isKind || b.around - a.around);
  const [first, second] = ranked;
  const isClear =
    first && (!second || first.isKind !== second.isKind || first.around > second.around);
  const sources = ranked.map(({ label: { file, line, text, component } }) => ({
    confidence: 'likely',
    file,
    line,
    text,
    component,
    enclosing: [],
  }));
  return isClear
    ? { source: sources[0], candidates: sources.slice(1, 1 + MOST_CANDIDATES) }
    : { candidates: sources.slice(0, MOST_CANDIDATES) };
}

module.exports = { findLabel, readLabels };
