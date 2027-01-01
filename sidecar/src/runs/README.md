# `sidecar/src/runs/`

Runs one command on another of the user's PCs, in a copy of a Git project as it is
now. `snapshot.ts`, `projectCopy.ts` and `runWorker.ts` are plain functions for
packing, recreating and running. Around them, `runClient.ts` (the asking PC) and
`runHost.ts` (the asked PC) keep a run going through lost lines and restarts.
The link itself is the `LinkedPcs` seam in `runLink.ts`.

## One record per run

Each side saves one record per run, and everything follows from it.

- **Asking PC:** `remote-runs/runs/<id>.json` is written before the first message
  and deleted once the chat has the result or the other PC confirmed the stop. One
  worker per record packs, sends, starts, follows and delivers. Each step may be
  repeated, so after a lost line or a restart it goes on. The tool call only
  watches it, for 45 seconds.
- **Asked PC:** `runs/<caller>-<id>/` holds the record, the output and the bundle.
  The caller is part of the name, so no other PC finds the run. The record is
  saved before the command starts and kept for a day, so the same run never
  starts twice. What a restart interrupts becomes failed, not run again. The record
  also names the command's process, so the next start ends what a crash left running
  before it answers any call.
- `endRunsOf(callerId)` ends all runs of a PC that was removed or may no longer run
  commands here.
- A stop is saved first, then sent until it is confirmed. It is also remembered for a
  run the asked PC doesn't know yet, because its start may still be on the way.

One run at a time, for at most an hour each. Finished outputs go after a day, or the
oldest first past 200 MB. On the asking PC they stay for seven days.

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
node tools/run-tests.mjs sidecar/src/runs/runs.test.ts sidecar/src/runs/runLink.test.ts
```
