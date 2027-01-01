# `sidecar/src/runs/`

Plain functions for snapshotting a Git project on one PC, recreating that exact
copy on another PC, and running one command there. They know nothing about
chats, harnesses, or the link transport.

## What it never does

- Never modifies the user's Git index, branch, working files, or refs (even on failure).
- Never sends local edits, staged changes, or untracked `.env` / `.env.*` files; every `.env*` path in the snapshot matches `HEAD` (or is absent if `HEAD` has none).
- Never runs repository or user Git hooks, or waits on interactive Git/SSH prompts.
- Never pushes anywhere or forwards credentials embedded in a remote URL.
- Never buffers a Git bundle or unbounded command output in memory.
- Never passes a branch, file, or folder name through a shell; only the user's command runs in a shell.

## Order of operations

1. `createSnapshot(folder)` (`snapshot.ts`) copies the user's index to a temp index, adds unsaved work (keeping `.env*` identical to `HEAD`, refusing submodules and Git LFS), and returns `{ projectId, commit, offer, skippedEnv, originUrl, upstreamRef }`.
2. `fetchProjectBase({ copiesDir, projectId, originUrl, upstreamRef, offer, signal })` (`projectCopy.ts`) fetches from the remote and returns which offered commits the copy already holds (`have`) plus its previous `lastRun` commit.
3. `createBundle({ repoRoot, commit, have, lastRun })` (`snapshot.ts`) writes only missing commits to a Git bundle file, chaining onto `lastRun` so unchanged unsaved files are not re-sent.
4. `applyProjectSnapshot({ copiesDir, projectId, commit, bundlePath, signal })` (`projectCopy.ts`) unpacks the bundle file, clears stale `index.lock`, checks out `commit`, cleans non-ignored leftovers (including nested repos), and installs changed lock files (returning install errors without blocking the run).
5. `runCommand({ cwd, command, outputFile, skippedEnv, timeoutMs, signal })` (`runWorker.ts`) runs the command in a dedicated process group, caps `outputFile`, stops left-over processes (and all descendants on stop/timeout), closes lingering streams, and returns exit code, tail, and `.env` hint.

## Run alone

```bash
node tools/run-tests.mjs sidecar/src/runs/runs.test.ts
```
