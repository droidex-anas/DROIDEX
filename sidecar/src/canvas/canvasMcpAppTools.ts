// The canvas tool for the chat's app code: it holds the code to the kit version
// the project's design-system.json names, as a frame is held to its kit under
// the guide rule. It needs no canvas, so any chat in such a project can call it.

import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { tool, type DroidTool } from '@factory/droid-sdk/node';
import type { DesignSystemRef, SourceFiles } from '@droidex/protocol';
import { ADHERENCE_CODES } from './canvasDiagnostics.js';
import { canvasError, CanvasCommandError } from './canvasError.js';
import type { CanvasToolContext } from './canvasMcpContext.js';
import { designSystemCheckSchema } from './canvasMcpSchemas.js';
import { checkAdherence } from './compiler.js';
import { DESIGN_SYSTEM_MANIFEST, readDesignSystemManifest } from './designSystemManifest.js';
import { readDesignSystem, type DesignSystem } from './designSystems.js';
import {
  folderInside,
  isFileSystemError,
  linkedPath,
  projectRelativePath,
  readProjectText,
} from './projectPaths.js';

const SOURCE_FILE = /\.(?:tsx|ts|jsx|js|css)$/;
// Installed packages and build output are not the app's own code.
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['node_modules', 'dist']);
const MAX_FILES = 200;
const MAX_BYTES = 2 * 1024 * 1024;
/** Where a DROIDEX app starts, which the finding for code that ignores the kit names. */
const APP_ENTRY = 'src/main.tsx';

export function canvasMcpAppTools(context: CanvasToolContext): DroidTool[] {
  return [
    tool(
      'design_system_check',
      'Check this chat’s app code against the design system its project’s design-system.json names, the way DROIDEX checks a canvas frame against its kit: colours, fonts, type sizes, radii, spacing and shadows the kit does not define, Tailwind’s default palette and scale classes, and code that imports nothing from @droidex/design-system. Reads the .tsx, .ts, .jsx, .js and .css files under src/, or under the paths named. Returns each finding with its file, line, code and message; no findings means the code follows the kit. Findings come a bounded number at a time, so check again after fixing them.',
      designSystemCheckSchema.shape,
      (raw) =>
        context.run(raw, 'read', async (scope) => {
          const { paths } = designSystemCheckSchema.parse(raw);
          return checkAppCode(context.projectFolder(scope.appSessionId), paths);
        }),
    ),
  ];
}

async function checkAppCode(folder: string | null, paths: readonly string[]) {
  if (folder === null)
    throw canvasError('invalid_input', 'This chat has no project folder to check.', {
      next: 'Tell the user the check runs in a chat started in the app’s folder.',
    });
  const ref = await readDesignSystemManifest(folder);
  if (!ref)
    throw canvasError(
      'invalid_input',
      `This project has no valid ${DESIGN_SYSTEM_MANIFEST} naming the design system it builds on.`,
      {
        next: 'Tell the user the check needs an app made with New app… on a design system in DROIDEX, or a canvas export.',
      },
    );
  const system = await manifestKit(ref);
  const { files, unread, limited } = await readSources(await realpath(folder), paths);
  const checked = Object.keys(files);
  if (checked.length === 0)
    throw canvasError(
      'invalid_input',
      `No .tsx, .ts, .jsx, .js or .css file under ${paths.join(', ')} could be checked.`,
      { next: 'Name the files or folders that hold the app’s UI code in paths.' },
    );
  const entry = checked.includes(APP_ENTRY) ? APP_ENTRY : checked[0];
  // In the compiler's process, the only one that loads the TypeScript parser.
  const diagnostics = await checkAdherence(files, system, 'guide');
  return {
    designSystem: { id: system.id, version: system.version, name: system.name },
    filesChecked: checked.length,
    // The check names a frame's entry for code that ignores the kit; an app's is its own.
    findings: diagnostics.map((diagnostic) =>
      diagnostic.code === ADHERENCE_CODES.unused ? { ...diagnostic, file: entry } : diagnostic,
    ),
    ...(limited
      ? {
          note: `Only the first ${String(checked.length)} files were checked. Name narrower paths to check the rest.`,
        }
      : {}),
    ...(unread.length > 0 ? { notChecked: unread } : {}),
  };
}

async function manifestKit(ref: DesignSystemRef): Promise<DesignSystem> {
  try {
    return await readDesignSystem(ref);
  } catch (error) {
    if (!(error instanceof CanvasCommandError) || error.code !== 'version_mismatch') throw error;
    throw canvasError(
      'version_mismatch',
      `This DROIDEX does not have version ${String(ref.version)} of the design system ${ref.id}, which ${DESIGN_SYSTEM_MANIFEST} names.`,
      { next: 'Tell the user to restore that design system version in DROIDEX.' },
    );
  }
}

/**
 * The source files under the named paths, by project path, in name order up to
 * the bounds; `unread` names files too large or not UTF-8 to check.
 */
async function readSources(root: string, paths: readonly string[]) {
  const files: SourceFiles = {};
  const unread: string[] = [];
  const identities = new Set<string>();
  let count = 0;
  let bytes = 0;
  for (const named of paths)
    for await (const file of sourcePaths(root, named)) {
      if (count === MAX_FILES) return { files, unread, limited: true };
      const read = await readProjectText(root, file);
      if ('problem' in read) {
        unread.push(file);
        continue;
      }
      // Overlapping paths, or two spellings of one file on a case-insensitive disk.
      if (identities.has(read.identity)) continue;
      bytes += Buffer.byteLength(read.text);
      if (bytes > MAX_BYTES) return { files, unread, limited: true };
      identities.add(read.identity);
      files[file] = read.text;
      count += 1;
    }
  return { files, unread, limited: false };
}

/** The source files a named project path is or holds, never through a link. */
async function* sourcePaths(root: string, named: string): AsyncGenerator<string> {
  const relative = projectRelativePath(named);
  if ('problem' in relative) throw canvasError('invalid_input', relative.problem);
  const full = path.join(root, ...relative.path.split('/'));
  const entry = await lstat(full).catch((error: unknown) => {
    if (isFileSystemError(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))
      throw canvasError('invalid_input', `${relative.path} does not exist in the project.`, {
        next: 'Name the files or folders that hold the app’s UI code in paths.',
      });
    throw error;
  });
  if (entry.isSymbolicLink()) throw linkedPath(relative.path);
  if (entry.isFile()) {
    if (!SOURCE_FILE.test(relative.path))
      throw canvasError(
        'invalid_input',
        `${relative.path} is not a .tsx, .ts, .jsx, .js or .css file.`,
      );
    yield relative.path;
    return;
  }
  await folderInside(root, full, relative.path);
  yield* folderSources(root, relative.path);
}

async function* folderSources(root: string, folder: string): AsyncGenerator<string> {
  const entries = await readdir(path.join(root, ...folder.split('/')), { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entry of entries) {
    // Hidden entries are tools' and the system's; links are skipped, never followed.
    if (entry.name.startsWith('.')) continue;
    const file = `${folder}/${entry.name}`;
    if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name)) yield* folderSources(root, file);
    else if (entry.isFile() && SOURCE_FILE.test(entry.name)) yield file;
  }
}
