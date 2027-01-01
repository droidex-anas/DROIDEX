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
  worker per record packs, sends, starts, follows and delivers, in that order. Every
  call may be repeated, so a lost line only makes it ask again. It gives up after a day of
  trying, in which the time this PC slept doesn't count. After a restart, or a start
  without an answer, it asks the other PC for the run first: what is there it follows, and
  what never arrived it sends, unless the run is over a day old. The tool call only watches
  it, for 45 seconds.
- **Asked PC:** `runs/<caller>-<id>/` holds the record, the output and the bundle.
  The caller is part of the name, so no other PC finds the run. The record is
  saved before the command starts and kept for a day, so the same run never
  starts twice, even when its start arrives again. What a restart interrupts becomes
  failed, not run again. The record also names the command's process, so the next start
  ends what a crash left running before it answers any call.
- `endRunsOf(callerId)` ends all runs of a PC that was removed or may no longer run
  commands here.
- A stop is saved, and sent until it is confirmed. It is also remembered for a
  run the asked PC doesn't know yet, because its start may still be on the way.

A failure names the PC it happened on, `This PC: …` or `Desktop: …`, and then uses the
system's own words, for example for a full disk.

One run at a time, for at most an hour each. Finished outputs go after a day. On the
asking PC they stay for seven days.

## Only the files travel

The first run sends all files of the project, every later one only what changed since the
last run there. The copy therefore has no Git history and no branches, and a command that
compares with a branch fails there. The other PC keeps the last run's commit and tells it
when asked. The same files always give the same commit, so an unchanged project sends
nothing. If that commit is gone, here after a `git gc` or there with a deleted copy, all
files go again.

The first plan was that the other PC fetches the project from GitHub and gets the rest as
a bundle. We send only the files instead: a PC without a GitHub sign-in then needs nothing,
every later run saves two fetches, and a lot of code goes. The price is a slower first run
where GitHub would have worked there, and the missing history.

All worktrees of a project share one copy. A second clone in another folder has its
own. A partial clone (`--filter`) with a sparse checkout can't be sent, since files are
missing here.

## What it never does

- Never modifies the user's Git index, branch, working files, or refs (even on failure).
- Never sends a private file (`privateFiles.ts`) other than as it was last committed, and never tells the other PC its name.
- Never runs repository or user Git hooks, or waits on interactive Git/SSH prompts.
- Never pushes or fetches anywhere, and never sends a remote's address, the history or a commit message.
- Never buffers a Git bundle or unbounded command output in memory.
- Never passes a branch, file, or folder name through a shell; only the user's command runs in a shell.

## Private files

`privateFiles.ts` holds the one list: `.env` files, private keys, sign-ins, cloud
credentials and `.json` files with a private key in them. The result names what stayed
here, ignored files included, except those inside a folder that is ignored as a whole.

It does not catch a token in a file with an ordinary name, a service account without a
private key in it, or what is already committed. A local change that Git was told to
overlook (`skip-worktree`, `assume-unchanged`) is not sent, but not named either.

## Order of operations

1. `createSnapshot(folder)` (`snapshot.ts`) copies the user's index to a temp index, adds unsaved work (private files only as in `HEAD`, refusing submodules and Git LFS), and returns `{ projectId, repoRoot, tree, notSent }`.
2. `lastRunIn(copyDir)` (`projectCopy.ts`) returns the commit of the last run there.
3. `createBundle({ repoRoot, tree, lastRun })` (`snapshot.ts`) writes the files to a Git bundle as one commit without a parent, leaving out what `lastRun` already brought. Nothing is sent when nothing changed. Over 200 MB, the run fails before the first byte is sent.
4. `applyProjectSnapshot({ copiesDir, projectId, commit, bundlePath, signal })` (`projectCopy.ts`) unpacks the bundle file, which Git takes whole or not at all, clears stale `index.lock`, checks out `commit`, cleans non-ignored leftovers (including nested repos), and installs changed lock files (returning install errors without blocking the run).
5. `runCommand({ cwd, command, outputFile, timeoutMs, signal })` (`runWorker.ts`) runs the command in a dedicated process group, caps `outputFile`, stops left-over processes (and all descendants on stop/timeout), closes lingering streams, and returns the exit code and tail.

## Run alone

```bash
node tools/run-tests.mjs sidecar/src/runs/runs.test.ts sidecar/src/runs/runLink.test.ts
```
