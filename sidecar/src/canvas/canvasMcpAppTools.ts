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
import { isFileSystemError, readProjectText } from './projectPaths.js';

/** Where an app keeps its code, all of which the check reads. */
const SOURCE_FOLDER = 'src';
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
      'Check this chat’s app code against the design system its project’s design-system.json names, the way DROIDEX checks a canvas frame against its kit: colours, fonts, type sizes, radii, spacing and shadows the kit does not define, Tailwind’s default palette and scale classes, and code that imports nothing from @droidex/design-system. Reads the .tsx, .ts, .jsx, .js and .css files under src/. Returns each finding with its file, line, code and message; no findings means the code follows the kit. Findings come a bounded number at a time, so check again after fixing them. A large app is read a bounded number of files at a time: when the check stops early, call again with the offset it returns to check the rest.',
      designSystemCheckSchema.shape,
      (raw) =>
        context.run(raw, 'read', async (scope) => {
          const { offset } = designSystemCheckSchema.parse(raw);
          return checkAppCode(context.projectFolder(scope.appSessionId), offset);
        }),
    ),
  ];
}

async function checkAppCode(folder: string | null, offset: number) {
  if (folder === null)
    throw canvasError('invalid_input', 'This chat has no project folder to check.', {
      next: 'Tell the user the check runs in a chat started in the app’s folder.',
    });
  const ref = await readDesignSystemManifest(folder);
  if (!ref)
    throw canvasError(
      'invalid_input',
      `This project’s ${DESIGN_SYSTEM_MANIFEST} is missing, invalid or names Auto, so there is no design system to check against.`,
      {
        next: 'Tell the user the check needs an app built on a design system: one made with New app… on a design system in DROIDEX, or a canvas export of a design that uses one.',
      },
    );
  const system = await manifestKit(ref);
  const root = await realpath(folder);
  const { files, unread, limited, next } = await readSources(root, offset);
  const checked = Object.keys(files);
  if (checked.length === 0)
    throw canvasError(
      'invalid_input',
      `No .tsx, .ts, .jsx, .js or .css file under ${SOURCE_FOLDER}/ could be checked.`,
      { next: `Tell the user the check reads the app’s code under ${SOURCE_FOLDER}/.` },
    );
  const entry = checked.includes(APP_ENTRY) ? APP_ENTRY : checked[0];
  // In the compiler's process, the only one that loads the TypeScript parser.
  const diagnostics = await checkAdherence(files, system);
  // Code past this page may use the kit, so code that ignores it is reported
  // once, on the first page, after the same check has read the whole app.
  const ignored =
    offset === 0 &&
    unread.length === 0 &&
    ignoresKit(diagnostics) &&
    !(limited && (await usesKitFrom(root, next, system)));
  return {
    designSystem: { id: system.id, version: system.version, name: system.name },
    filesChecked: checked.length,
    // The check names a frame's entry for code that ignores the kit; an app's is its own.
    findings: diagnostics.flatMap((diagnostic) => {
      if (diagnostic.code !== ADHERENCE_CODES.unused) return [diagnostic];
      return ignored ? [{ ...diagnostic, file: entry }] : [];
    }),
    ...(limited
      ? {
          note: `The check stopped after ${String(checked.length)} files, as much as it reads at once. Call it again with offset ${String(next)} to check the files after them.`,
          nextOffset: next,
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
 * The source files under src/, by project path, in name order from `offset`
 * up to the bounds; `unread` names files too large or not UTF-8 to check,
 * which count toward the bound too. `next` is the offset a stopped read
 * continues from.
 */
async function readSources(root: string, offset: number) {
  const files: SourceFiles = {};
  const unread: string[] = [];
  // A link is never followed, so src/ must be a folder itself.
  const source = await lstat(path.join(root, SOURCE_FOLDER)).catch((error: unknown) => {
    if (isFileSystemError(error) && error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!source?.isDirectory()) return { files, unread, limited: false, next: offset };
  let seen = 0;
  let count = 0;
  let bytes = 0;
  for await (const file of folderSources(root, SOURCE_FOLDER)) {
    seen += 1;
    if (seen <= offset) continue;
    // Stopped only once another file is known to be left.
    if (count === MAX_FILES) return { files, unread, limited: true, next: offset + count };
    const read = await readProjectText(root, file);
    if ('problem' in read) {
      unread.push(file);
    } else {
      bytes += Buffer.byteLength(read.text);
      // This file did not fit, so the next read starts with it.
      if (bytes > MAX_BYTES) return { files, unread, limited: true, next: offset + count };
      files[file] = read.text;
    }
    count += 1;
  }
  return { files, unread, limited: false, next: offset + count };
}

function ignoresKit(diagnostics: readonly { code: string }[]) {
  return diagnostics.some((diagnostic) => diagnostic.code === ADHERENCE_CODES.unused);
}

/** Whether the app's code from `offset` on uses the kit; a file it cannot read might. */
async function usesKitFrom(root: string, offset: number, system: DesignSystem): Promise<boolean> {
  for (let from = offset; ; ) {
    const page = await readSources(root, from);
    if (page.unread.length > 0) return true;
    if (!ignoresKit(await checkAdherence(page.files, system))) return true;
    if (!page.limited) return false;
    from = page.next;
  }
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
