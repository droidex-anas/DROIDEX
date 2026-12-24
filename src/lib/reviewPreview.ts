import {
  authorizeFilesRoot,
  canonicalPath,
  listFiles,
  readAttachmentPreview,
  readFilePreview,
} from './desktop';
import type { FilePreviewPayload } from './desktopContract';
import { previewErrorMessage } from './filePreview';
import { comparablePath, normalizePath } from './pathComparison';
import {
  isWorkspaceFilePath,
  pathFileName,
  relativeWorkspaceFilePath,
  resolveFilePath,
} from './pathDisplay';

/** `root` is the workspace folder the file was read from, or null for a file elsewhere. */
type PreviewResult = { preview: FilePreviewPayload; root: string | null } | { error: string };

function isMissing(message: string) {
  return /ENOENT|no such file/i.test(message);
}

// What the person reads when a named file cannot be shown: the file's name and
// why, never the IPC wrapper around a filesystem error.
function previewError(path: string, message: string) {
  return isMissing(message) ? `Could not find ${pathFileName(path)}.` : message;
}

// A reply often names a file by its name or a partial path alone. When it is
// not where that path points, the workspace file it most likely means is the
// one whose path ends with it, in the first root that has one.
async function findInWorkspace(
  roots: string[],
  path: string,
  list: (dir: string) => Promise<string[]>,
) {
  for (const root of roots) {
    const wanted = comparablePath(relativeWorkspaceFilePath(path, root));
    const files = await list(root);
    const relative = files.find((file) => {
      const listed = comparablePath(file);
      return listed === wanted || listed.endsWith(`/${wanted}`);
    });
    if (relative) return { root, relative };
  }
  return null;
}

// One detached preview owns the in-flight authorization/read. Cancellation is
// synchronous so Close or a git-file selection invalidates it before React's
// next commit, including while a native workspace permission dialog is open.
export function createReviewPreviewRequest({
  authorizeRoot = authorizeFilesRoot,
  readPreview = readFilePreview,
  readOutside = readAttachmentPreview,
  expandPath = canonicalPath,
  listWorkspaceFiles = listFiles,
} = {}) {
  let generation = 0;
  return {
    cancel() {
      generation += 1;
    },
    async load(
      cwd: string,
      named: string,
      onResult: (result: PreviewResult) => void,
      fallbackRoot?: string,
    ) {
      const request = ++generation;
      const path = named.startsWith('~/') ? await expandPath(named) : named;
      if (request !== generation) return;
      const known = [cwd, fallbackRoot].filter((root): root is string => Boolean(root));
      const roots = [...new Map(known.map((root) => [normalizePath(root), root])).values()].filter(
        (root) => isWorkspaceFilePath(path, [root]),
      );
      // An agent often leaves a screenshot, a recording or a PDF in a folder of
      // its own. The person clicked that one file, so only it is read.
      if (roots.length === 0) {
        try {
          const preview = await readOutside(resolveFilePath(path, cwd));
          if (request === generation) onResult({ preview, root: null });
        } catch (error) {
          if (request === generation) {
            onResult({ error: previewError(path, previewErrorMessage(error)) });
          }
        }
        return;
      }
      for (const [index, root] of roots.entries()) {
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
          if (isMissing(message) && index < roots.length - 1) continue;
          const found = isMissing(message)
            ? await findInWorkspace(roots, path, listWorkspaceFiles)
            : null;
          if (request !== generation) return;
          let failure = message;
          if (found) {
            try {
              const accessToken = await authorizeRoot(found.root);
              if (request !== generation) return;
              const preview = await readPreview(accessToken, found.relative);
              if (request === generation) onResult({ preview, root: found.root });
              return;
            } catch (retryError) {
              failure = retryError instanceof Error ? retryError.message : failure;
            }
          }
          if (request === generation) onResult({ error: previewError(path, failure) });
          return;
        }
      }
    },
  };
}
