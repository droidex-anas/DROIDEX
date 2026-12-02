import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export interface RemovalIntent {
  op: string;
  target: string;
  root: string;
  startedAt: number;
}

// Durable removal supervision. The intent file is written synchronously before
// admission commits, so a crash at any later point — including mid-Git — leaves
// evidence no message delivery could lose. Each operation owns one file, so
// overlapping generations never erase one another; an inherited intent is
// retired only when its target is gone, because nothing else proves the
// orphaned Git process finished.
function intentsDir(baseDir: string): string {
  return join(baseDir, 'worktree-removal-intents');
}

function intentPath(baseDir: string, op: string): string {
  return join(intentsDir(baseDir), `${op.replace(/[^a-zA-Z0-9-]/g, '')}.json`);
}

export function writeRemovalIntent(baseDir: string, intent: RemovalIntent): void {
  mkdirSync(intentsDir(baseDir), { recursive: true });
  const path = intentPath(baseDir, intent.op);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(intent)}\n`, 'utf8');
  renameSync(`${path}.tmp`, path);
}

export function clearRemovalIntent(baseDir: string, op: string): void {
  try {
    unlinkSync(intentPath(baseDir, op));
  } catch {
    // Already settled or never written.
  }
}

export function readRemovalIntents(baseDir: string): RemovalIntent[] {
  let entries: string[];
  try {
    entries = readdirSync(intentsDir(baseDir));
  } catch {
    return [];
  }
  const intents: RemovalIntent[] = [];
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(intentsDir(baseDir), entry), 'utf8'));
      const record = parsed as Partial<RemovalIntent> | null;
      if (
        record &&
        typeof record.op === 'string' &&
        typeof record.target === 'string' &&
        typeof record.root === 'string'
      )
        intents.push({
          op: record.op,
          target: record.target,
          root: record.root,
          startedAt: typeof record.startedAt === 'number' ? record.startedAt : 0,
        });
    } catch {
      // A truncated write can only come from a crash mid-rename, which is
      // atomic, or filesystem damage; either way other intents still load.
    }
  }
  return intents;
}

export function clearRemovalIntentsForTarget(baseDir: string, target: string): void {
  for (const intent of readRemovalIntents(baseDir)) {
    if (intent.target === target) clearRemovalIntent(baseDir, intent.op);
  }
}
