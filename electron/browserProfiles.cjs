// The browser's profiles, each with sign-ins of its own, and which one a chat's
// page is on. A page keeps the profile it opened with until the user switches
// it; one opened later starts on the profile the user picked last.

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { SecretsRefusal } = require('./secretsFile.cjs');

// The first profile keeps the partition the browser had before there were
// others, so nobody is signed out by them.
const FIRST = { id: 'default', name: 'Personal' };
const MAX_NAME = 40;
// A page's profile outlives the page: quitting closes them all, and a chat has
// to come back to the account it was on. Only the oldest are let go.
const MAX_PAGES = 1000;

function createBrowserProfiles({ filePath, basePartition }) {
  let state;

  function current() {
    state ??= read();
    return state;
  }

  const empty = () => ({ profiles: [FIRST], latest: FIRST.id, pages: {} });

  function read() {
    let text;
    try {
      text = fs.readFileSync(filePath(), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return empty();
      // Read again the next time it is needed: its profiles are still there.
      throw error;
    }
    try {
      const { profiles, latest, pages } = JSON.parse(text);
      const known = new Set(profiles.map(({ id }) => id));
      if (!known.has(FIRST.id)) throw new Error('the first profile is missing');
      return {
        profiles,
        latest: known.has(latest) ? latest : FIRST.id,
        pages: Object.fromEntries(Object.entries(pages).filter(([, id]) => known.has(id))),
      };
    } catch (error) {
      console.error('[browser] profiles could not be read: %s', error.message);
      // Kept aside: the next page opened would write over it.
      fs.renameSync(filePath(), `${filePath()}.unreadable`);
      return empty();
    }
  }

  function save(changed) {
    const pages = Object.fromEntries(Object.entries(changed.pages).slice(-MAX_PAGES));
    const next = { ...changed, pages };
    const temporary = `${filePath()}.tmp`;
    fs.mkdirSync(path.dirname(temporary), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flush: true });
    fs.renameSync(temporary, filePath());
    state = next;
  }

  function find(id) {
    const profile = current().profiles.find((entry) => entry.id === id);
    if (!profile) throw new SecretsRefusal('That profile is no longer there.');
    return profile;
  }

  function nameFrom(text, except) {
    const name = typeof text === 'string' ? text.trim().slice(0, MAX_NAME) : '';
    if (!name) throw new SecretsRefusal('Give the profile a name.');
    const isTaken = current().profiles.some(
      (entry) => entry.id !== except && entry.name.toLowerCase() === name.toLowerCase(),
    );
    if (isTaken) throw new SecretsRefusal(`There is already a profile called ${name}.`);
    return name;
  }

  function partitionOf(id) {
    find(id);
    return id === FIRST.id ? basePartition : `${basePartition}-${id}`;
  }

  function partitionOfPage(browserSessionId) {
    const { pages, latest } = current();
    if (!pages[browserSessionId])
      save({ ...current(), pages: { ...pages, [browserSessionId]: latest } });
    return partitionOf(current().pages[browserSessionId]);
  }

  /** Pages from before there were profiles have the sign-ins of the first one. */
  function keepPages({ pages: opened }) {
    const { pages } = current();
    const unknown = opened.filter((page) => !pages[page]);
    if (!unknown.length) return;
    const kept = Object.fromEntries(unknown.map((page) => [page, FIRST.id]));
    save({ ...current(), pages: { ...kept, ...pages } });
  }

  function create({ name }) {
    const profile = { id: randomUUID(), name: nameFrom(name) };
    save({ ...current(), profiles: [...current().profiles, profile] });
    return profile;
  }

  function rename({ id, name }) {
    find(id);
    const next = nameFrom(name, id);
    save({
      ...current(),
      profiles: current().profiles.map((entry) => (entry.id === id ? { id, name: next } : entry)),
    });
  }

  /** Returns the pages that were on it, which go to the first profile. */
  function remove({ id }) {
    find(id);
    if (id === FIRST.id) throw new SecretsRefusal('The first profile cannot be deleted.');
    const { profiles, latest, pages } = current();
    const moved = Object.keys(pages).filter((page) => pages[page] === id);
    save({
      profiles: profiles.filter((entry) => entry.id !== id),
      latest: latest === id ? FIRST.id : latest,
      pages: { ...pages, ...Object.fromEntries(moved.map((page) => [page, FIRST.id])) },
    });
    return moved;
  }

  /** Puts a page on a profile, and the pages opened after it. */
  function use({ browserSessionId, id }) {
    find(id);
    const { pages } = current();
    save({
      ...current(),
      latest: id,
      pages: browserSessionId ? { ...pages, [browserSessionId]: id } : pages,
    });
  }

  return {
    list: () => ({ ...current(), firstId: FIRST.id }),
    nameOf: (id) => find(id).name,
    partitionOf,
    partitionOfPage,
    keepPages,
    create,
    rename,
    remove,
    use,
  };
}

module.exports = { createBrowserProfiles };
