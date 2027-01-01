import { readFile, rm } from 'node:fs/promises';
import { z } from 'zod';
import { writeFileAtomically } from '../projects/atomicWrite.js';

/** Whether opening the links failed because the saved list makes no sense. */
export const isDamagedList = (error: unknown) =>
  error instanceof SyntaxError || error instanceof z.ZodError;

/** The signed list of PCs in a file that only this user can read. */
export function linkFile(path: string) {
  return {
    loadList: () =>
      readFile(path, 'utf8').catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
      }),
    saveList: (text: string) => writeFileAtomically(path, text),
    deleteList: () => rm(path, { force: true }),
  };
}
