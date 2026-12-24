import { existsSync, readdirSync, statSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { altSessionRoots } from './droidProfiles.js';
import { providerSessionsDir } from './droidexPaths.js';
import type { SessionFileScan, SessionFileStat } from './sessionFileCache.js';

export interface SessionFileScanScope {
  // Provider session IDs owned by DROIDEX (app_sessions, compaction chains, child_sessions).
  ownedProviderSessionIds: ReadonlySet<string>;
}

type SessionRootKind = 'provider' | 'droid-main' | 'droid-alt';

function isMissingSessionPath(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export function scanSessionFileTree(scope?: SessionFileScanScope): SessionFileScan {
  const files = new Map<string, SessionFileStat>();
  const unreadablePaths = new Set<string>();
  let isComplete = true;
  // Alt profiles are private extra logins, so they never replace or break a Main
  // chat: their roots are walked last, in profile order, and a file whose
  // identity an earlier root already has is skipped.
  const walk = (dir: string, depth: number, rootKind: SessionRootKind) => {
    if (depth > 4) return;
    // A directory can be removed between the root check and this readdir
    // (a parallel Droid CLI run compacting/deleting sessions). Skip a
    // vanished subtree instead of letting the throw abort the whole scan,
    // which would abort the cache reconcile it backs.
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      isComplete = false;
      return;
    }
    const settingsNames = new Set<string>();
    for (const entry of entries) {
      if (entry.name.endsWith('.settings.json')) settingsNames.add(entry.name);
    }
    for (const entry of entries) {
      const name = entry.name;
      const path = join(dir, name);
      if (entry.isDirectory()) {
        walk(path, depth + 1, rootKind);
        continue;
      }
      if (entry.isSymbolicLink()) {
        let target;
        try {
          target = statSync(path);
        } catch (error) {
          if (!isMissingSessionPath(error)) {
            if (name.endsWith('.jsonl')) {
              const id = name.slice(0, -'.jsonl'.length);
              if (!scope || rootKind === 'provider' || scope.ownedProviderSessionIds.has(id)) {
                unreadablePaths.add(path);
              }
            } else if (!name.endsWith('.settings.json')) {
              isComplete = false;
            }
          }
          continue;
        }
        if (target.isDirectory()) {
          walk(path, depth + 1, rootKind);
          continue;
        }
        if (name.endsWith('.jsonl')) {
          recordJsonlFile(path, name, target, rootKind, dir, settingsNames);
        }
        continue;
      }
      if (!name.endsWith('.jsonl')) continue;
      const id = name.slice(0, -'.jsonl'.length);
      if (rootKind === 'droid-alt' && files.has(id)) continue;
      if (scope && rootKind !== 'provider' && !scope.ownedProviderSessionIds.has(id)) continue;
      let stat;
      try {
        stat = statSync(path);
      } catch (error) {
        if (!isMissingSessionPath(error)) unreadablePaths.add(path);
        continue;
      }
      recordJsonlFile(path, name, stat, rootKind, dir, settingsNames);
    }
  };

  const recordJsonlFile = (
    path: string,
    name: string,
    stat: Stats,
    rootKind: SessionRootKind,
    dir: string,
    settingsNames: Set<string>,
  ) => {
    const id = name.slice(0, -'.jsonl'.length);
    if (rootKind === 'droid-alt' && files.has(id)) return;
    if (scope && rootKind !== 'provider' && !scope.ownedProviderSessionIds.has(id)) return;
    const settingsName = `${id}.settings.json`;
    let settingsMtimeMs: number | null = null;
    if (settingsNames.has(settingsName)) {
      try {
        settingsMtimeMs = statSync(join(dir, settingsName)).mtimeMs;
      } catch {
        settingsMtimeMs = null;
      }
    }
    files.set(id, {
      path,
      birthtimeMs: stat.birthtimeMs,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      settingsMtimeMs,
    });
  };

  const mainRoot = join(homedir(), '.factory', 'sessions');
  if (existsSync(mainRoot)) walk(mainRoot, 0, 'droid-main');
  const providerRoot = providerSessionsDir();
  if (existsSync(providerRoot)) walk(providerRoot, 0, 'provider');
  for (const { root } of altSessionRoots()) {
    if (existsSync(root)) walk(root, 0, 'droid-alt');
  }
  return { files, unreadablePaths, isComplete };
}

// Stats one session file and its settings sidecar. Null means the file is gone;
// other inspection failures throw so reconciliation can retry later.
export function statSessionFile(path: string): SessionFileStat | null {
  try {
    const stat = statSync(path);
    let settingsMtimeMs: number | null = null;
    try {
      settingsMtimeMs = statSync(path.replace(/\.jsonl$/, '.settings.json')).mtimeMs;
    } catch {
      settingsMtimeMs = null;
    }
    return {
      path,
      birthtimeMs: stat.birthtimeMs,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      settingsMtimeMs,
    };
  } catch (error) {
    if (isMissingSessionPath(error)) return null;
    throw error;
  }
}
