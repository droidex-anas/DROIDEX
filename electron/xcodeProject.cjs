const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const MAX_DEPTH = 3;
const SKIPPED = new Set(['node_modules', 'Pods', 'Carthage', 'DerivedData', 'build']);

/**
 * The Xcode workspace, or else project, nearest to the top of a folder and at
 * most three folders down.
 */
async function findXcodeProject(folder) {
  // Looking through the whole home folder would make macOS ask the user for
  // access to their documents and photos.
  if (path.resolve(folder) === os.homedir()) return undefined;
  let level = [folder];
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth += 1) {
    const folders = (await Promise.all(level.map(readFolders))).flat();
    for (const extension of ['.xcworkspace', '.xcodeproj']) {
      const found = folders.find((entry) => entry.endsWith(extension));
      if (found) return found;
    }
    level = folders;
  }
  return undefined;
}

async function readFolders(folder) {
  // One that is gone or closed to DROIDEX holds no project the user can build here.
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .filter(({ name }) => !SKIPPED.has(name))
    .map(({ name }) => path.join(folder, name));
}

module.exports = { findXcodeProject };
