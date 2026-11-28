import { authorizeFilesRoot, readFilePreview } from './desktop';
import type { FilePreviewPayload } from './desktopContract';
import { normalizePath } from './pathComparison';
import { relativeWorkspaceFilePath } from './pathDisplay';

type PreviewResult = { preview: FilePreviewPayload; root: string } | { error: string };

// One detached preview owns the in-flight authorization/read. Cancellation is
// synchronous so Close or a git-file selection invalidates it before React's
// next commit, including while a native workspace permission dialog is open.
export function createReviewPreviewRequest({
  authorizeRoot = authorizeFilesRoot,
  readPreview = readFilePreview,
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
          const missing =
            /ENOENT|no such file/i.test(message) || message.includes('outside the workspace');
          if (!missing || index === uniqueRoots.length - 1) {
            onResult({ error: message });
            return;
          }
        }
      }
    },
  };
}
