import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { captureFile, profileFiles, RECENT_FILES_MS } from './libraryCapture.js';
import type { LibraryService } from './LibraryService.js';
interface CanvasManifestLite {
  canvasId?: string;
  name?: string;
  removing?: boolean;
  updatedAt?: number;
  designs?: {
    designId?: string;
    name?: string;
    hidden?: boolean;
    revisionId?: string | null;
    lastWorkingRevisionId?: string | null;
  }[];
}

export async function runWorkspaceBackfill(
  library: LibraryService,
  projects: ReadonlyMap<string, string>,
) {
  let artifactsAdded = 0;

  // 1. Existing Canvas boards & frames -> Design artifacts
  const canvasesDir = join(library.userDataDir, 'canvases');
  if (existsSync(canvasesDir)) {
    try {
      for (const entry of readdirSync(canvasesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'design-systems') {
          continue;
        }
        const manifestPath = join(canvasesDir, entry.name, 'manifest.json');
        if (!existsSync(manifestPath)) continue;
        let manifest: CanvasManifestLite;
        try {
          manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as CanvasManifestLite;
        } catch {
          continue;
        }
        if (manifest.removing) continue;
        const canvasId = manifest.canvasId?.trim() ? manifest.canvasId : entry.name;
        for (const frame of manifest.designs ?? []) {
          const revision = frame.revisionId ?? frame.lastWorkingRevisionId;
          if (!frame.designId || frame.hidden || !revision) continue;
          const linked = library.captureFrame(
            {
              canvasId,
              frameId: frame.designId,
              frameName:
                [frame.name?.trim(), manifest.name?.trim()].find(Boolean) ?? 'Canvas design',
              revision,
            },
            manifest.updatedAt ?? Math.trunc(statSync(manifestPath).mtimeMs),
          );
          if (linked) artifactsAdded++;
        }
      }
    } catch {
      // Ignore unreadable canvases directory.
    }
  }

  let processed = 0;
  const realRoots = new Map<string, string>();
  for (const [file, origin] of profileFiles(library, Date.now() - RECENT_FILES_MS, projects)) {
    if (++processed % 16 === 0) await setImmediate();
    if (library.closed) break;
    if (captureFile(library, file, origin, realRoots)?.changed) artifactsAdded++;
  }
  return { artifactsAdded, memoriesAdded: 0 };
}
