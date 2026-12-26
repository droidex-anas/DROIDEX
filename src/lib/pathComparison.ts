function normalizedSegments(path: string, absolute: boolean): string[] {
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0 && segments.at(-1) !== '..') segments.pop();
      else if (!absolute) segments.push(segment);
      continue;
    }
    segments.push(segment);
  }
  return segments;
}

export function normalizePath(path: string): string {
  const slashed = path.replaceAll('\\', '/');
  const drive = /^[a-z]:/i.exec(slashed)?.[0] ?? '';
  const unc = !drive && slashed.startsWith('//');
  const absolute = slashed.startsWith('/') || drive.length > 0;
  let body: string;
  if (drive) body = slashed.slice(drive.length).replace(/^\//, '');
  else if (unc) body = slashed.slice(2);
  else body = slashed.replace(/^\//, '');
  const segments = normalizedSegments(body, absolute);
  let prefix = '';
  if (drive) prefix = `${drive}/`;
  else if (unc) prefix = '//';
  else if (absolute) prefix = '/';
  return `${prefix}${segments.join('/')}` || (absolute ? prefix : '.');
}

export function comparablePath(path: string): string {
  const normalized = normalizePath(path);
  const caseInsensitive =
    /^[a-z]:\//i.test(normalized) ||
    (typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod|windows/i.test(navigator.userAgent));
  return caseInsensitive ? normalized.toLocaleLowerCase('en-US') : normalized;
}

/** Whether `path` is the folder `root` or something in it. */
export function isPathInside(
  root: string | null | undefined,
  path: string | null | undefined,
): boolean {
  if (!root || !path) return false;
  const base = comparablePath(root);
  const target = comparablePath(path);
  // The root of a disk already ends in its slash.
  return target === base || target.startsWith(base.endsWith('/') ? base : `${base}/`);
}
