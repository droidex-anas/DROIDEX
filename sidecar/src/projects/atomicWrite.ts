import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { mkdir, open, unlink, utimes } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Replaces `path` so a crash leaves the old content or the new, never a torn file. */
export async function writeFileAtomically(
  path: string,
  content: string,
  checkCurrent?: () => void,
  modifiedAt?: number,
): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(content);
      if (modifiedAt !== undefined) await utimes(temporary, new Date(), new Date(modifiedAt));
      await file.sync();
    } finally {
      await file.close();
    }
    // Lead replacement must not get a turn between the authority check and commit.
    checkCurrent?.();
    renameSync(temporary, path);
  } catch (error) {
    await unlink(temporary).catch((cleanup: unknown) => {
      if (!(cleanup instanceof Error && 'code' in cleanup && cleanup.code === 'ENOENT'))
        console.warn('Could not remove an uncommitted Project file:', cleanup);
    });
    throw error;
  }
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
}
