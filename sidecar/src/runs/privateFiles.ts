import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';

/** Files that hold keys or sign-ins by their name, in any folder, whatever their case. */
const PRIVATE_NAMES = [
  /^\.env(rc|[^a-z].*)?$/i,
  /\.(env|pem|key|p8|p12|pfx|ppk|jks|keystore)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^(\.npmrc|\.yarnrc(\.yml)?|\.netrc|_netrc|\.pypirc|\.pgpass|\.git-credentials)$/i,
  /^(credentials|credentials\.json|application_default_credentials\.json|kubeconfig)$/i,
];
/** Everything in these folders is private. */
const PRIVATE_FOLDERS = /^\.(aws|azure|gcloud|kube|ssh|gnupg)$/i;
/** A service account has no fixed name, so a .json file is private when it contains this. */
export const PRIVATE_KEY = 'PRIVATE KEY-----';

const MAX_NAMED = 10;

/** A backup copy counts as the file it was made of. */
const withoutBackup = (path: string) => path.replace(/(~|\.bak|\.old)+$/i, '');

export const isJson = (path: string) => /\.json$/i.test(withoutBackup(path));

/** Takes a path as Git gives it. A folder ends with a slash. */
export function hasPrivateName(path: string): boolean {
  const folders = withoutBackup(path).split('/');
  const name = folders.pop() ?? '';
  return (
    PRIVATE_NAMES.some((pattern) => pattern.test(name)) ||
    folders.some((folder) => PRIVATE_FOLDERS.test(folder))
  );
}

export async function holdsPrivateKey(jsonFile: string, maxBytes = Infinity): Promise<boolean> {
  try {
    if (!(await lstat(jsonFile)).isFile()) return false;
    let tail = '';
    for await (const part of createReadStream(jsonFile, { encoding: 'latin1', end: maxBytes })) {
      const text = tail + String(part);
      if (text.includes(PRIVATE_KEY)) return true;
      tail = text.slice(-PRIVATE_KEY.length);
    }
    return false;
  } catch {
    // What can't be checked stays here.
    return true;
  }
}

/** Names the files for the chat, those nearest to the project's root first. */
export function nameFiles(files: readonly { path: string; note?: string }[]): string | undefined {
  if (files.length === 0) return undefined;
  const depth = (path: string) => path.split('/').length;
  const names = [...files]
    .sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path))
    .slice(0, MAX_NAMED)
    .map(({ path, note }) => path.replace(/\p{Cc}/gu, '?') + (note ? ` (${note})` : ''));
  const more = files.length - names.length;
  return names.join(', ') + (more > 0 ? ` and ${String(more)} more` : '');
}
