const fs = require('node:fs/promises');
const path = require('node:path');

const SOURCES = 'com.apple.buildphase.sources';
const OVERLAY = '-vfsoverlay';
/** What runs in the app itself. A widget or another extension does not. */
const LIBRARY = /\.(framework|library)(\.static|\.dynamic)?$|\.objfile$/;

/** Where Xcode notes down a project's targets and its packages', before it builds or tells settings. */
const notesOf = (derivedData) =>
  path.join(derivedData, 'Build/Intermediates.noindex/XCBuildData/PIFCache');

/** Xcode writes the notes again the next time, but never removes the ones that are out of date. */
const forgetModules = (derivedData) =>
  fs.rm(notesOf(derivedData), { recursive: true, force: true });

/**
 * The Swift modules in an app, as `[{ name, files, untraced }]`, which is what the
 * tracer takes. `files` are in `folder` and in no other module, and `untraced`
 * are the rest.
 */
async function readModules(derivedData, { projectFile, target, swiftFlags = '' }, folder) {
  const [projects, targets] = await Promise.all([
    readNotes(derivedData, 'project'),
    readNotes(derivedData, 'target'),
  ]);
  const targetOf = new Map();
  let app;
  for (const project of projects.values()) {
    const fileOf = filesIn(project);
    for (const name of project.targets) {
      const found = targets.get(name);
      const { guid, dependencies = [], buildPhases = [], buildConfigurations } = found;
      const files = buildPhases
        .filter(({ type }) => type === SOURCES)
        .flatMap(({ buildFiles }) =>
          buildFiles.map(({ fileReference }) => fileOf.get(fileReference)),
        )
        .filter((file) => file?.endsWith('.swift'));
      const type = found.productTypeIdentifier ?? '';
      const hasOverlay = JSON.stringify(buildConfigurations).includes(OVERLAY);
      targetOf.set(guid, { guid, type, dependencies, files, hasOverlay });
      if (found.name === target && project.path === projectFile) app = targetOf.get(guid);
    }
  }
  if (!app) throw new Error(`Xcode noted down no target ${target}.`);

  const used = new Set([app]);
  for (const { dependencies } of used)
    for (const { guid } of dependencies) if (targetOf.has(guid)) used.add(targetOf.get(guid));

  // It may already have the compiler read something else in place of a file.
  if (swiftFlags.includes(OVERLAY) || used.values().some(({ hasOverlay }) => hasOverlay))
    throw new Error('It has a file overlay of its own.');

  const uses = new Map();
  for (const { files } of used) for (const file of files) uses.set(file, (uses.get(file) ?? 0) + 1);
  const root = await fs.realpath(folder);
  const modules = [...used].filter((found) => found === app || LIBRARY.test(found.type));
  return Promise.all(
    modules.map(async ({ guid, files }) => {
      const real = await Promise.all(files.map((file) => fs.realpath(file)));
      const isOwn = (file, index) =>
        file.startsWith(root + path.sep) && uses.get(files[index]) === 1;
      return {
        name: guid,
        files: real.filter(isOwn),
        untraced: real.filter((file, index) => !isOwn(file, index)),
      };
    }),
  );
}

/** By their names in the notes. */
async function readNotes(derivedData, kind) {
  const folder = path.join(notesOf(derivedData), kind);
  const names = await fs.readdir(folder);
  return new Map(
    await Promise.all(
      names.map(async (name) => [
        name.replace(/-json$/, ''),
        JSON.parse(await fs.readFile(path.join(folder, name), 'utf8')),
      ]),
    ),
  );
}

/** Where a project's files are, by the ids that its targets know them by. */
function filesIn({ projectDirectory, groupTree }) {
  const files = new Map();
  const visit = ({ guid, sourceTree, path: name = '', children = [] }, around) => {
    // The rest are in Xcode or among what the build makes.
    const base = { '<group>': around, '<absolute>': '/', SOURCE_ROOT: projectDirectory }[
      sourceTree
    ];
    if (base === undefined) return;
    const place = path.resolve(base, name);
    files.set(guid, place);
    for (const child of children) visit(child, place);
  };
  visit(groupTree, projectDirectory);
  return files;
}

module.exports = { forgetModules, readModules };
