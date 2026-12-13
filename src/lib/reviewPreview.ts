import { authorizeFilesRoot, listFiles, readFilePreview } from './desktop';
import type { FilePreviewPayload } from './desktopContract';
import { comparablePath, normalizePath } from './pathComparison';
import { pathFileName, relativeWorkspaceFilePath } from './pathDisplay';

type PreviewResult = { preview: FilePreviewPayload; root: string } | { error: string };

function isMissing(message: string) {
  return /ENOENT|no such file/i.test(message);
}

// What the person reads when a named file cannot be shown: the file's name and
// why, never the IPC wrapper around a filesystem error.
function previewError(path: string, message: string) {
  const name = pathFileName(path);
  if (isMissing(message)) return `Could not find ${name} in this workspace.`;
  if (message.includes('outside the workspace')) {
    return `${name} is outside this workspace, so Files cannot open it.`;
  }
  return message;
}

// A reply often names a file by its name or a partial path alone. When it is
// not where that path points, the workspace file it most likely means is the
// one whose path ends with it.
async function findInWorkspace(
  root: string,
  path: string,
  list: (dir: string) => Promise<string[]>,
) {
  const tail = path.replace(/^\.\//, '');
  if (tail.startsWith('/')) return null;
  const wanted = comparablePath(tail);
  const files = await list(root);
  return (
    files.find((file) => {
      const listed = comparablePath(file);
      return listed === wanted || listed.endsWith(`/${wanted}`);
    }) ?? null
  );
}

// One detached preview owns the in-flight authorization/read. Cancellation is
// synchronous so Close or a git-file selection invalidates it before React's
// next commit, including while a native workspace permission dialog is open.
export function createReviewPreviewRequest({
  authorizeRoot = authorizeFilesRoot,
  readPreview = readFilePreview,
  listWorkspaceFiles = listFiles,
} = {}) {
  let generation = 0;
  return {
    cancel() {
      generation += 1;
    },
    async load(
      cwd: string,
      path: string,
      onResult: (result: PreviewResult) => void,
      fallbackRoot?: string,
    ) {
      const request = ++generation;
      const roots = [cwd, fallbackRoot].filter((root): root is string => Boolean(root));
      const uniqueRoots = [...new Map(roots.map((root) => [normalizePath(root), root])).values()];
      for (const [index, root] of uniqueRoots.entries()) {
        try {
          const relative = relativeWorkspaceFilePath(path, root);
          const accessToken = await authorizeRoot(root);
          if (request !== generation) return;
          const preview = await readPreview(accessToken, relative);
          if (request !== generation) return;
          onResult({ preview, root });
          return;
        } catch (error) {
          if (request !== generation) return;
          const message = error instanceof Error ? error.message : 'Could not preview this file.';
          const missing = isMissing(message) || message.includes('outside the workspace');
          if (missing && index < uniqueRoots.length - 1) continue;
          const found = isMissing(message)
            ? await findInWorkspace(uniqueRoots[0], path, listWorkspaceFiles)
            : null;
          if (request !== generation) return;
          if (found) {
            try {
              const accessToken = await authorizeRoot(uniqueRoots[0]);
              const preview = await readPreview(accessToken, found);
              if (request === generation) onResult({ preview, root: uniqueRoots[0] });
              return;
            } catch {
              // Falls through to the plain message below.
            }
          }
          if (request === generation) onResult({ error: previewError(path, message) });
          return;
        }
      }
    },
  };
}
