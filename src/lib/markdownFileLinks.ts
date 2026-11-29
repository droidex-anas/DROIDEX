import { localImageFilePath, workspaceFilePath } from './localImage';
import { stripFileLineSuffix } from './prosePaths';

// A markdown destination that names a workspace file, or null when it is a web
// link/anchor instead. Citations may carry `:line[:column]`; Review opens the
// containing file rather than a filename with that suffix in it.
export function markdownFileLinkPath(
  href: string,
  workspaceRoot: string | undefined,
): string | null {
  // In markdown a leading // is a protocol-relative web URL, not a POSIX path.
  if (href.startsWith('//')) return null;
  const filePath = localImageFilePath(href) ?? workspaceFilePath(href, workspaceRoot);
  return filePath === null ? null : stripFileLineSuffix(filePath);
}
