# `sidecar/src/runs/`

Plain functions for snapshotting a Git project on one PC, recreating that exact
copy on another PC, and running one command there. They know nothing about
chats, harnesses, or the link transport.

## What it never does

- Never modifies the user's Git index, branch, working files, or refs (even on failure).
- Never includes untracked `.env` or `.env.*` files, even when Git does not ignore them.
- Never pushes anywhere or forwards credentials embedded in a remote URL.
- Never buffers a Git bundle or unbounded command output in memory.
- Never passes a branch, file, or folder name through a shell; only the user's command runs in a shell.

## Order of operations

1. `createSnapshot(folder)` (`snapshot.ts`) builds one temporary commit of all non-ignored files (excluding untracked `.env*`) and returns `{ projectId, commit, originUrl, upstreamRef }`.
2. `fetchProjectBase({ copiesDir, projectId, originUrl, upstreamRef })` (`projectCopy.ts`) fetches what the remote already has into the other PC's copy and returns the `have` commit list.
3. `createBundle({ repoRoot, commit, have })` (`snapshot.ts`) writes only the missing commits to a Git bundle file (or returns `{ needed: false }` when nothing is missing).
4. `applyProjectSnapshot({ copiesDir, projectId, commit, bundle })` (`projectCopy.ts`) unpacks the bundle file/stream, checks out `commit`, cleans non-ignored leftovers, and installs packages only where a lock file changed.
5. `runCommand({ cwd, command, outputFile, signal })` (`runWorker.ts`) runs the command in a dedicated process group, caps `outputFile`, returns exit code + tail (+ missing `.env` hint), and stops the whole process tree on abort.

## Run alone

```bash
node tools/run-tests.mjs sidecar/src/runs/runs.test.ts
```
