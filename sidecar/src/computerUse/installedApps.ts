import { execFile } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { childEnv } from '../childEnv.js';

const execFileAsync = promisify(execFile);

const FOLDERS = ['/Applications', '/System/Applications', join(homedir(), 'Applications')];
const FINDER = '/System/Library/CoreServices/Finder.app';

// One process reads every app's bundle ID. Spotlight could too, but it can be
// off and leaves out some of macOS's own apps.
const READ_BUNDLE_IDS = `ObjC.import('Foundation');
function run(paths) {
  return JSON.stringify(
    paths.map((path) => ObjC.unwrap($.NSBundle.bundleWithPath(path).bundleIdentifier) ?? null),
  );
}`;
const bundleIdsSchema = z.array(z.string().nullable());

/** The apps in the Applications folders, by the names Finder shows there. */
export async function installedApps(): Promise<{ name: string; bundleId: string }[]> {
  const found = await Promise.all(FOLDERS.map((folder) => appsIn(folder, { subfolders: true })));
  const paths = [...found.flat(), FINDER];
  const { stdout } = await execFileAsync(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', READ_BUNDLE_IDS, ...paths],
    { env: childEnv() },
  );
  const bundleIds = bundleIdsSchema.parse(JSON.parse(stdout));
  return paths.flatMap((path, index) => {
    const bundleId = bundleIds[index];
    return bundleId ? [{ name: basename(path, '.app'), bundleId }] : [];
  });
}

// Some apps sit one folder down, such as those in Utilities.
async function appsIn(folder: string, { subfolders }: { subfolders: boolean }): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((): Dirent[] => []);
  const apps = await Promise.all(
    entries.map(async (entry) => {
      const path = join(folder, entry.name);
      if (entry.name.endsWith('.app')) return [path];
      return subfolders && entry.isDirectory() ? appsIn(path, { subfolders: false }) : [];
    }),
  );
  return apps.flat();
}
