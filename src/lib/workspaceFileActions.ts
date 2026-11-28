import { authorizeFilesRoot, openFileDefault, revealFile } from './desktop';
import { relativeWorkspaceFilePath } from './pathDisplay';

async function authorizedWorkspaceFile(cwd: string, path: string) {
  return {
    accessToken: await authorizeFilesRoot(cwd),
    relative: relativeWorkspaceFilePath(path, cwd),
  };
}

/** Opens a workspace file with the operating system's default application. */
export async function openWorkspaceFile(cwd: string, path: string): Promise<void> {
  const { accessToken, relative } = await authorizedWorkspaceFile(cwd, path);
  await openFileDefault(accessToken, relative);
}

/** Reveals a workspace file in the operating system's file manager. */
export async function revealWorkspaceFile(cwd: string, path: string): Promise<void> {
  const { accessToken, relative } = await authorizedWorkspaceFile(cwd, path);
  await revealFile(accessToken, relative);
}
