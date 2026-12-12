import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { mkdir, open, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Replaces `path` so a crash leaves the old content or the new, never a torn file. */
export async function writeFileAtomically(
  path: string,
  content: string,
  checkCurrent?: () => void,
): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    // Lead replacement must not get a turn between the authority check and commit.
    checkCurrent?.();
    renameSync(temporary, path);
    if (process.platform !== 'win32') {
      try {
        const folder = await open(directory, 'r');
        try {
          await folder.sync();
        } finally {
          await folder.close();
        }
      } catch (error) {
        // The rename already committed. Rolling back its companion file would split the pair.
        console.warn('Could not sync the Project directory after replacement:', error);
      }
    }
  } finally {
    await unlink(temporary).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    });
  }
}
