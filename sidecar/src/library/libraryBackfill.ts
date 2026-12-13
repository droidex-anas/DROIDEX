import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { captureFile, profileFiles, RECENT_FILES_MS } from './libraryCapture.js';
import type { LibraryService } from './LibraryService.js';
import {
  droidexMemoryWorkspace,
  extractMemoryItemsFromSource,
  readProjectTitles,
} from './libraryImport.js';

const MAX_BACKFILL_DOC_BYTES = 512 * 1024;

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

export async function runWorkspaceBackfill(library: LibraryService, userDataDir: string) {
  let artifactsAdded = 0;
  let memoriesAdded = 0;
  const projects = readProjectTitles(userDataDir);

  // 1. Existing Canvas boards & frames -> Design artifacts
  const canvasesDir = join(userDataDir, 'canvases');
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

  // 2. Existing Project markdown docs/handoffs & NOTES.md / workspace memory
  const projectFilesDir = join(userDataDir, 'project-files');
  if (existsSync(projectFilesDir)) {
    // 2a. Workspace memory files -> active workspace memories (deduplicated)
    const repoMemDir = join(projectFilesDir, 'memory');
    if (existsSync(repoMemDir)) {
      try {
        for (const entry of readdirSync(repoMemDir, { withFileTypes: true })) {
          if (!entry.isFile() || !/\.(md|markdown)$/i.test(entry.name)) continue;
          const fullPath = join(repoMemDir, entry.name);
          const backfillKey = `backfill:wsmem:${entry.name}`;
          if (library.hasMetaKey(backfillKey)) continue;
          try {
            const stat = statSync(fullPath);
            if (stat.size === 0 || stat.size > MAX_BACKFILL_DOC_BYTES) continue;
            const content = readFileSync(fullPath, 'utf8');
            const workspaceKey = droidexMemoryWorkspace(content);
            const workspaceLabel = basename(workspaceKey ?? entry.name, extname(entry.name));
            const items = extractMemoryItemsFromSource(
              {
                id: fullPath,
                path: fullPath,
                label: `DROIDEX workspace memory · ${workspaceLabel}`,
                category: 'droidex-memory',
                ...(workspaceKey ? { workspaceKey } : {}),
                workspaceLabel,
                sizeBytes: stat.size,
                estimatedItems: 0,
                alreadyImported: false,
              },
              content,
            );
            memoriesAdded += library.memory.rememberMany(
              items.map((item) => ({ ...item, scope: 'workspace', sourceKind: 'import' })),
            ).importedCount;
            library.setMetaKey(backfillKey, '1');
          } catch {
            // Skip unreadable memory file.
          }
        }
      } catch {
        // Ignore unreadable directory.
      }
    }

    // 2b. Per-project docs and NOTES.md
    try {
      for (const projEntry of readdirSync(projectFilesDir, { withFileTypes: true })) {
        if (
          !projEntry.isDirectory() ||
          projEntry.name === 'memory' ||
          projEntry.name.startsWith('.')
        ) {
          continue;
        }
        const projectId = projEntry.name;
        const projectTitle = projects.get(projectId) ?? projectId.slice(0, 12);
        projects.set(projectId, projectTitle);
        const dirPath = join(projectFilesDir, projectId);
        const notes = readdirSync(dirPath, { withFileTypes: true }).find(
          (entry) => entry.isFile() && entry.name.toLowerCase() === 'notes.md',
        );
        if (notes) {
          const fullPath = join(dirPath, notes.name);
          const backfillKey = `backfill:notes:${projectId}`;
          if (library.hasMetaKey(backfillKey)) continue;
          try {
            const stat = statSync(fullPath);
            if (stat.size === 0 || stat.size > MAX_BACKFILL_DOC_BYTES) continue;
            const content = readFileSync(fullPath, 'utf8');
            const items = extractMemoryItemsFromSource(
              {
                id: fullPath,
                path: fullPath,
                label: `Team notes · ${projectTitle}`,
                category: 'droidex-notes',
                projectId,
                projectTitle,
                sizeBytes: stat.size,
                estimatedItems: 0,
                alreadyImported: false,
              },
              content,
            );
            memoriesAdded += library.memory.rememberMany(
              items.map((item) => ({ ...item, scope: 'team', sourceKind: 'import' })),
            ).importedCount;
            library.setMetaKey(backfillKey, '1');
          } catch {
            // Skip unreadable notes file.
          }
        }
      }
    } catch {
      // Ignore unreadable project-files dir.
    }
  }

  let processed = 0;
  const realRoots = new Map<string, string>();
  for (const [file, origin] of profileFiles(library, Date.now() - RECENT_FILES_MS, projects)) {
    if (++processed % 16 === 0) await setImmediate();
    if (library.closed) break;
    if (captureFile(library, file, origin, realRoots)?.changed) artifactsAdded++;
  }
  return { artifactsAdded, memoriesAdded };
}
