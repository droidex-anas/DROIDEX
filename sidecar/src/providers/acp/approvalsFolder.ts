import { join } from 'node:path';
import { droidexUserDataDir } from '../../droidexPaths.js';
import { writeFileAtomically } from '../../projects/atomicWrite.js';

/** Writes a harness's approval hook to a folder of DROIDEX's own, and answers with the folder. */
export async function approvalsFolder(
  name: string,
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const folder = join(droidexUserDataDir(), name);
  await Promise.all(
    Object.entries(files).map(([file, text]) => writeFileAtomically(join(folder, file), text)),
  );
  return folder;
}
