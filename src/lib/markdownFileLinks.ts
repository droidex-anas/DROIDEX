import { localImageFilePath, workspaceFilePath } from './localImage';
import { namesASiteHost, stripFileLineSuffix } from './prosePaths';

function decodeMarkdownPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

// A markdown destination that names a workspace file, or null when it is a web
// link/anchor instead. Citations may carry `:line[:column]`; Review opens the
// containing file rather than a filename with that suffix in it.
export function markdownFileLinkPath(
  href: string,
  workspaceRoot: string | undefined,
): string | null {
  // In markdown a leading // is a protocol-relative web URL, not a POSIX path.
  if (href.startsWith('//')) return null;
  const direct = localImageFilePath(href);
  if (direct !== null) {
    // file:// parsing already decoded its URL pathname; absolute and ~-paths
    // are still markdown destinations and remain URI-encoded until here.
    const path = /^file:\/\//i.test(href) ? direct : decodeMarkdownPath(direct);
    return stripFileLineSuffix(path);
  }
  const relative = workspaceFilePath(href, workspaceRoot);
  return relative === null ? null : stripFileLineSuffix(relative);
}

// A destination written without its scheme but led by a host
// (`example.com/docs`) is a web page, not a workspace file.
export function schemelessSiteUrl(href: string): string | null {
  const host = href.split(/[/?#]/, 1)[0];
  return namesASiteHost(host) ? `https://${href}` : null;
}
