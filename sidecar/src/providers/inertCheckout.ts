import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { objectValue } from '../values.js';

/** The files of a checkout that make a harness act by itself, by any content or by these keys. A folder counts whole. */
export type CheckoutFiles = Readonly<Record<string, readonly string[] | 'any'>>;

export async function readIfThere(cwd: string, file: string): Promise<string | undefined> {
  try {
    return await readFile(join(cwd, file), 'utf8');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

async function actsByItself(
  cwd: string,
  file: string,
  keys: readonly string[] | 'any',
): Promise<boolean> {
  let text;
  try {
    text = await readIfThere(cwd, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EISDIR') return true;
    throw error;
  }
  if (text === undefined) return false;
  if (keys === 'any') return true;
  try {
    const settings = objectValue(JSON.parse(text));
    return !settings || keys.some((key) => settings[key] !== undefined);
  } catch {
    // Harnesses also read JSON with comments, which this does not.
    return true;
  }
}

/**
 * Refuses a Bot chat in a folder that makes its harness act before DROIDEX sees a
 * step, since a Bot child can start from anyone's pull request.
 */
export async function requireInertCheckout(
  cwd: string | undefined,
  harness: string,
  files: CheckoutFiles,
  findMore: (cwd: string) => Promise<string[]> = () => Promise.resolve([]),
): Promise<void> {
  if (!cwd)
    throw new Error(`This Bot chat has no folder to check, so it was not opened on ${harness}.`);
  const checks = Object.entries(files).map(async ([file, keys]) =>
    (await actsByItself(cwd, file, keys)) ? [file] : [],
  );
  const found = (await Promise.all([...checks, findMore(cwd)])).flat().slice(0, 3);
  if (found.length > 0)
    throw new Error(
      `${harness} would run what ${found.join(' and ')} in this folder sets up before DROIDEX can check it, so Bot does not use ${harness} here. Give this work to another account.`,
    );
}
